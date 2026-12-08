package com.logbridge.agent.source;

import com.fasterxml.jackson.databind.JsonNode;
import com.logbridge.agent.event.SrcPos;
import com.logbridge.agent.spec.PipelineSpec;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;

/** MySQL 8 source via the row-based binlog (GTID mode recommended). Tables are named database.table. */
public final class MySqlDialect implements SourceDialect {

    @Override
    public Properties debeziumProperties(PipelineSpec spec, Path dataDir) throws SQLException {
        PipelineSpec.Endpoint s = spec.source();
        Properties p = Common.base(spec, dataDir);
        p.setProperty("connector.class", "io.debezium.connector.mysql.MySqlConnector");
        p.setProperty("database.hostname", s.text("host", "localhost"));
        p.setProperty("database.port", Integer.toString(s.integer("port", 3306)));
        p.setProperty("database.user", s.text("user", null));
        p.setProperty("database.password", s.secret("passwordEnv"));
        p.setProperty("database.server.id", s.text("serverId", "5400"));
        p.setProperty("database.ssl.mode", s.text("sslMode", "preferred"));
        p.setProperty("table.include.list", String.join(",", spec.tableNames().stream().map(Common::regexQuote).toList()));
        // The connector needs the DDL history to decode row events; it lives next to the offsets.
        p.setProperty("schema.history.internal", "io.debezium.storage.file.history.FileSchemaHistory");
        p.setProperty("schema.history.internal.file.filename",
                dataDir.resolve("offsets").resolve(spec.pipelineId() + ".schema-history.dat").toString());
        p.setProperty("include.schema.changes", "false");
        p.setProperty("bigint.unsigned.handling.mode", "precise");
        p.setProperty("connect.timeout.ms", "10000");
        String excluded = excludedColumns(spec);
        if (!excluded.isEmpty()) p.setProperty("column.exclude.list", excluded);
        return p;
    }

    private String excludedColumns(PipelineSpec spec) throws SQLException {
        List<String> out = new ArrayList<>();
        boolean needsLookup = spec.tables().stream().anyMatch(t -> !t.includeColumns().isEmpty());
        try (Connection c = needsLookup ? connect(spec.source()) : null) {
            for (PipelineSpec.TableSpec t : spec.tables()) {
                for (String col : t.excludeColumns()) out.add(Common.regexQuote(t.table() + "." + col));
                if (!t.includeColumns().isEmpty() && c != null) {
                    Set<String> keep = new HashSet<>(t.includeColumns());
                    keep.addAll(primaryKey(c, t.table()));
                    for (Map<String, Object> col : columnInfo(c, t.table())) {
                        String name = (String) col.get("name");
                        if (!keep.contains(name)) out.add(Common.regexQuote(t.table() + "." + name));
                    }
                }
            }
        }
        return String.join(",", out);
    }

    @Override
    public String srcPos(JsonNode source) {
        return SrcPos.mysql(source);
    }

    @Override
    public String tableName(JsonNode source) {
        return source.path("db").asText() + "." + source.path("table").asText();
    }

    @Override
    public Connection connect(PipelineSpec.Endpoint s) throws SQLException {
        Properties props = new Properties();
        props.setProperty("user", s.text("user", null));
        props.setProperty("password", s.secret("passwordEnv"));
        props.setProperty("sslMode", s.text("sslMode", "preferred").toUpperCase(Locale.ROOT));
        props.setProperty("connectTimeout", "10000");
        props.setProperty("allowPublicKeyRetrieval", "true");
        return DriverManager.getConnection("jdbc:mysql://" + s.text("host", "localhost") + ":" + s.integer("port", 3306) + "/", props);
    }

    @Override
    public List<Map<String, Object>> listTables(Connection c) throws SQLException {
        List<Map<String, Object>> out = new ArrayList<>();
        String sql = """
                SELECT t.table_schema, t.table_name, t.table_rows,
                       EXISTS (SELECT 1 FROM information_schema.table_constraints k
                               WHERE k.table_schema = t.table_schema AND k.table_name = t.table_name AND k.constraint_type = 'PRIMARY KEY')
                FROM information_schema.tables t
                WHERE t.table_type = 'BASE TABLE'
                  AND t.table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
                ORDER BY 1, 2""";
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            while (rs.next()) {
                String table = rs.getString(1) + "." + rs.getString(2);
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("table", table);
                long est = rs.getLong(3);
                m.put("rowEstimate", rs.wasNull() ? null : est);
                m.put("hasPrimaryKey", rs.getBoolean(4));
                out.add(m);
            }
        }
        for (Map<String, Object> m : out) m.put("columns", columnInfo(c, (String) m.get("table")));
        return out;
    }

    @Override
    public List<Map<String, Object>> checkPrerequisites(Connection c, PipelineSpec.Endpoint source, List<String> tables) throws SQLException {
        List<Map<String, Object>> checks = new ArrayList<>();
        Map<String, String> vars = new LinkedHashMap<>();
        try (Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SHOW GLOBAL VARIABLES WHERE Variable_name IN ('log_bin','binlog_format','binlog_row_image','gtid_mode','enforce_gtid_consistency','binlog_expire_logs_seconds')")) {
            while (rs.next()) vars.put(rs.getString(1), rs.getString(2));
        }
        checks.add(SourceDialect.check("log_bin", "ON".equalsIgnoreCase(vars.get("log_bin")), "log_bin = " + vars.get("log_bin"),
                "-- enable binary logging (log_bin) and restart"));
        checks.add(SourceDialect.check("binlog_format", "ROW".equalsIgnoreCase(vars.get("binlog_format")), "binlog_format = " + vars.get("binlog_format"),
                "SET PERSIST binlog_format = 'ROW';"));
        checks.add(SourceDialect.check("binlog_row_image", "FULL".equalsIgnoreCase(vars.get("binlog_row_image")), "binlog_row_image = " + vars.get("binlog_row_image"),
                "SET PERSIST binlog_row_image = 'FULL';"));
        checks.add(SourceDialect.check("gtid_mode", "ON".equalsIgnoreCase(vars.get("gtid_mode")), "gtid_mode = " + vars.get("gtid_mode") + " (recommended)",
                "-- recommended: SET PERSIST enforce_gtid_consistency = ON; then step gtid_mode to ON"));
        String expire = vars.get("binlog_expire_logs_seconds");
        boolean longEnough = expire == null || Long.parseLong(expire) == 0 || Long.parseLong(expire) >= 86_400;
        checks.add(SourceDialect.check("binlog_retention", longEnough, "binlog_expire_logs_seconds = " + expire,
                "SET PERSIST binlog_expire_logs_seconds = 604800; -- keep at least a day, a week recommended"));

        String grants = grants(c).toUpperCase(Locale.ROOT);
        boolean all = grants.contains("ALL PRIVILEGES ON *.*");
        for (String priv : List.of("REPLICATION SLAVE", "REPLICATION CLIENT", "RELOAD", "SHOW DATABASES")) {
            boolean ok = all || grants.contains(priv);
            checks.add(SourceDialect.check("privilege:" + priv.toLowerCase(Locale.ROOT).replace(' ', '_'), ok, priv + (ok ? " granted" : " missing"),
                    "GRANT " + priv + " ON *.* TO '" + source.text("user", "") + "'@'%';"));
        }

        for (String t : tables) {
            String[] parts = t.split("\\.", 2);
            boolean exists, pk;
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT COUNT(*), SUM(EXISTS (SELECT 1 FROM information_schema.table_constraints k
                           WHERE k.table_schema = t.table_schema AND k.table_name = t.table_name AND k.constraint_type = 'PRIMARY KEY'))
                    FROM information_schema.tables t WHERE t.table_schema = ? AND t.table_name = ?""")) {
                ps.setString(1, parts[0]);
                ps.setString(2, parts[1]);
                try (ResultSet rs = ps.executeQuery()) {
                    rs.next();
                    exists = rs.getInt(1) > 0;
                    pk = rs.getInt(2) > 0;
                }
            }
            checks.add(SourceDialect.check("select:" + t, exists, t + (exists ? " is readable" : " not found or not readable"),
                    "GRANT SELECT ON " + parts[0] + ".* TO '" + source.text("user", "") + "'@'%';"));
            checks.add(SourceDialect.check("primary_key:" + t, pk, t + (pk ? " has" : " has no") + " primary key",
                    "-- add a primary key to " + t + " (tables without one are not supported yet)"));
        }
        return checks;
    }

    private static String grants(Connection c) throws SQLException {
        StringBuilder sb = new StringBuilder();
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("SHOW GRANTS")) {
            while (rs.next()) sb.append(rs.getString(1)).append('\n');
        }
        return sb.toString();
    }

    @Override
    public long countRows(Connection c, String table) throws SQLException {
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("SELECT COUNT(*) FROM " + Common.mysqlQualified(table))) {
            rs.next();
            return rs.getLong(1);
        }
    }

    private static List<String> primaryKey(Connection c, String table) throws SQLException {
        String[] parts = table.split("\\.", 2);
        List<String> out = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT column_name FROM information_schema.key_column_usage WHERE table_schema = ? AND table_name = ? AND constraint_name = 'PRIMARY'")) {
            ps.setString(1, parts[0]);
            ps.setString(2, parts[1]);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) out.add(rs.getString(1));
            }
        }
        return out;
    }

    private static List<Map<String, Object>> columnInfo(Connection c, String table) throws SQLException {
        String[] parts = table.split("\\.", 2);
        List<Map<String, Object>> out = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT column_name, column_type, is_nullable = 'YES' FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position")) {
            ps.setString(1, parts[0]);
            ps.setString(2, parts[1]);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("name", rs.getString(1));
                    m.put("type", rs.getString(2));
                    m.put("nullable", rs.getBoolean(3));
                    out.add(m);
                }
            }
        }
        return out;
    }
}
