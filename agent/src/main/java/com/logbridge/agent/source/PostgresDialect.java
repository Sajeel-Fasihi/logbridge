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
import java.util.Map;
import java.util.Properties;
import java.util.Set;

/** PostgreSQL source via pgoutput logical decoding. The publication is created by the DBA (prerequisites). */
public final class PostgresDialect implements SourceDialect {

    public static String slotName(String pipelineId) {
        return ("lb_" + pipelineId).toLowerCase().replaceAll("[^a-z0-9_]", "_");
    }

    @Override
    public Properties debeziumProperties(PipelineSpec spec, Path dataDir) throws SQLException {
        PipelineSpec.Endpoint s = spec.source();
        Properties p = Common.base(spec, dataDir);
        p.setProperty("connector.class", "io.debezium.connector.postgresql.PostgresConnector");
        p.setProperty("database.hostname", s.text("host", "localhost"));
        p.setProperty("database.port", Integer.toString(s.integer("port", 5432)));
        p.setProperty("database.user", s.text("user", null));
        p.setProperty("database.password", s.secret("passwordEnv"));
        p.setProperty("database.dbname", s.text("database", null));
        p.setProperty("database.sslmode", s.text("sslMode", "disable"));
        p.setProperty("plugin.name", "pgoutput");
        p.setProperty("slot.name", s.text("slotName", slotName(spec.pipelineId())));
        p.setProperty("publication.name", s.text("publicationName", "logbridge_pub"));
        p.setProperty("publication.autocreate.mode", "disabled");
        p.setProperty("table.include.list", String.join(",", spec.tableNames().stream().map(Common::regexQuote).toList()));
        p.setProperty("interval.handling.mode", "string");
        p.setProperty("hstore.handling.mode", "json");
        String excluded = excludedColumns(spec);
        if (!excluded.isEmpty()) p.setProperty("column.exclude.list", excluded);
        return p;
    }

    /** includeColumns is turned into an exclude list (primary key columns are never excluded). */
    private String excludedColumns(PipelineSpec spec) throws SQLException {
        List<String> out = new ArrayList<>();
        boolean needsLookup = spec.tables().stream().anyMatch(t -> !t.includeColumns().isEmpty());
        Connection c = needsLookup ? connect(spec.source()) : null;
        try {
            for (PipelineSpec.TableSpec t : spec.tables()) {
                for (String col : t.excludeColumns()) out.add(Common.regexQuote(t.table() + "." + col));
                if (!t.includeColumns().isEmpty() && c != null) {
                    Set<String> keep = new HashSet<>(t.includeColumns());
                    keep.addAll(primaryKey(c, t.table()));
                    for (String col : columns(c, t.table())) {
                        if (!keep.contains(col)) out.add(Common.regexQuote(t.table() + "." + col));
                    }
                }
            }
        } finally {
            if (c != null) c.close();
        }
        return String.join(",", out);
    }

    @Override
    public String srcPos(JsonNode source) {
        return SrcPos.postgres(source);
    }

    @Override
    public String tableName(JsonNode source) {
        return source.path("schema").asText() + "." + source.path("table").asText();
    }

    @Override
    public Connection connect(PipelineSpec.Endpoint s) throws SQLException {
        Properties props = new Properties();
        props.setProperty("user", s.text("user", null));
        props.setProperty("password", s.secret("passwordEnv"));
        props.setProperty("sslmode", s.text("sslMode", "disable"));
        props.setProperty("connectTimeout", "10");
        props.setProperty("ApplicationName", "logbridge-agent");
        return DriverManager.getConnection(
                "jdbc:postgresql://" + s.text("host", "localhost") + ":" + s.integer("port", 5432) + "/" + s.text("database", null), props);
    }

    @Override
    public List<Map<String, Object>> listTables(Connection c) throws SQLException {
        List<Map<String, Object>> out = new ArrayList<>();
        String sql = """
                SELECT n.nspname, c.relname, greatest(c.reltuples, 0)::bigint AS est,
                       EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary) AS has_pk
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                  AND n.nspname NOT LIKE 'pg_toast%' AND has_table_privilege(c.oid, 'SELECT')
                ORDER BY 1, 2""";
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            while (rs.next()) {
                String table = rs.getString(1) + "." + rs.getString(2);
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("table", table);
                m.put("rowEstimate", rs.getLong(3));
                m.put("hasPrimaryKey", rs.getBoolean(4));
                m.put("columns", columnInfo(c, table));
                out.add(m);
            }
        }
        return out;
    }

    @Override
    public List<Map<String, Object>> checkPrerequisites(Connection c, PipelineSpec.Endpoint source, List<String> tables) throws SQLException {
        List<Map<String, Object>> checks = new ArrayList<>();
        String wal = scalar(c, "SHOW wal_level");
        checks.add(SourceDialect.check("wal_level", "logical".equals(wal), "wal_level = " + wal,
                "-- set wal_level = logical in postgresql.conf / parameter group, then restart"));

        String user = source.text("user", "");
        Boolean repl = bool(c, "SELECT rolreplication OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid WHERE m.member = u.oid AND r.rolname = 'rds_replication') FROM pg_roles u WHERE u.rolname = ?", user);
        checks.add(SourceDialect.check("replication_role", Boolean.TRUE.equals(repl), "user " + user + (Boolean.TRUE.equals(repl) ? " can" : " cannot") + " use logical replication",
                "ALTER ROLE " + user + " WITH REPLICATION;"));

        String freeSlots = scalar(c, "SELECT (SELECT setting::int FROM pg_settings WHERE name = 'max_replication_slots') - count(*) FROM pg_replication_slots");
        checks.add(SourceDialect.check("replication_slots", freeSlots != null && Integer.parseInt(freeSlots) > 0, freeSlots + " free replication slot(s)",
                "-- increase max_replication_slots, then restart"));

        String pub = source.text("publicationName", "logbridge_pub");
        Boolean pubExists = bool(c, "SELECT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = ?)", pub);
        checks.add(SourceDialect.check("publication", Boolean.TRUE.equals(pubExists), "publication " + pub + (Boolean.TRUE.equals(pubExists) ? " exists" : " is missing"),
                "CREATE PUBLICATION " + pub + " FOR TABLE " + String.join(", ", tables) + ";"));

        for (String t : tables) {
            Boolean inPub = Boolean.TRUE.equals(pubExists)
                    ? bool(c, "SELECT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = ? AND schemaname || '.' || tablename = ?)", pub, t)
                    : Boolean.FALSE;
            checks.add(SourceDialect.check("publication_table:" + t, Boolean.TRUE.equals(inPub), t + (Boolean.TRUE.equals(inPub) ? " is" : " is not") + " in the publication",
                    "ALTER PUBLICATION " + pub + " ADD TABLE " + t + ";"));
            Boolean canRead = bool(c, "SELECT has_table_privilege(?, 'SELECT')", t);
            checks.add(SourceDialect.check("select:" + t, Boolean.TRUE.equals(canRead), "SELECT on " + t,
                    "GRANT SELECT ON " + t + " TO " + user + ";"));
            Boolean pk = bool(c, "SELECT EXISTS (SELECT 1 FROM pg_index WHERE indrelid = ?::regclass AND indisprimary)", t);
            checks.add(SourceDialect.check("primary_key:" + t, Boolean.TRUE.equals(pk), t + (Boolean.TRUE.equals(pk) ? " has" : " has no") + " primary key",
                    "-- add a primary key to " + t + " (tables without one are not supported yet)"));
        }
        return checks;
    }

    @Override
    public long countRows(Connection c, String table) throws SQLException {
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("SELECT count(*) FROM " + Common.pgQualified(table))) {
            rs.next();
            return rs.getLong(1);
        }
    }

    /**
     * A transactional logical-decoding message (no table, no row data). After a restart the Postgres connector only
     * finishes locating its position when the next change arrives; until then a blocking snapshot cannot start.
     */
    @Override
    public void nudge(PipelineSpec.Endpoint source) throws SQLException {
        try (Connection c = connect(source); Statement s = c.createStatement()) {
            s.execute("SELECT pg_logical_emit_message(true, 'logbridge', 'resync')");
        }
    }

    private static List<String> primaryKey(Connection c, String table) throws SQLException {
        List<String> out = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = ?::regclass AND i.indisprimary")) {
            ps.setString(1, Common.pgQualified(table));
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) out.add(rs.getString(1));
            }
        }
        return out;
    }

    private static List<String> columns(Connection c, String table) throws SQLException {
        return columnInfo(c, table).stream().map(m -> (String) m.get("name")).toList();
    }

    private static List<Map<String, Object>> columnInfo(Connection c, String table) throws SQLException {
        String[] parts = table.split("\\.", 2);
        List<Map<String, Object>> out = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT column_name, data_type, is_nullable = 'YES' FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position")) {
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

    private static String scalar(Connection c, String sql) throws SQLException {
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            return rs.next() ? rs.getString(1) : null;
        }
    }

    private static Boolean bool(Connection c, String sql, String... params) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            for (int i = 0; i < params.length; i++) ps.setString(i + 1, params[i]);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getBoolean(1) : null;
            }
        }
    }
}
