package com.logbridge.agent.writer.postgres;

import com.fasterxml.jackson.databind.JsonNode;
import com.logbridge.agent.batch.BatchManifest;
import com.logbridge.agent.batch.BatchSink;
import com.logbridge.agent.event.ChangeEvent;
import com.logbridge.agent.writer.BatchReader;
import com.logbridge.agent.writer.ColumnType;
import com.logbridge.agent.writer.TargetTable;
import com.logbridge.agent.writer.TargetTable.Col;
import com.logbridge.agent.writer.ValueConverter;
import com.logbridge.agent.writer.WriteOptions;
import java.io.StringReader;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.postgresql.PGConnection;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Applies flushes to a PostgreSQL destination. One transaction per flush (all tables), so the flush is either fully
 * applied or not at all; the caller commits source offsets only after {@link #apply} returns.
 */
public final class PostgresWriter implements BatchSink, AutoCloseable {
    private static final Logger log = LoggerFactory.getLogger(PostgresWriter.class);

    private final PostgresDestinationConfig config;
    private final WriteOptions options;
    private final BatchReader reader;
    private final Path batchDir;
    /** Columns known to exist per destination table (lower-cased lookups are NOT used: names are quoted, exact). */
    private final Map<String, Set<String>> knownColumns = new HashMap<>();
    private Connection conn;

    public PostgresWriter(PostgresDestinationConfig config, WriteOptions options, BatchReader reader, Path batchDir) {
        this.config = config;
        this.options = options;
        this.reader = reader;
        this.batchDir = batchDir;
    }

    @Override
    public void apply(BatchManifest manifest) throws Exception {
        Connection c = connection();
        try {
            for (BatchManifest.TableFile f : manifest.files()) {
                applyTable(c, f);
            }
            c.commit();
        } catch (Exception e) {
            safeRollback(c);
            // Drop the connection and the column cache: the next attempt starts clean.
            closeQuietly();
            knownColumns.clear();
            throw e;
        }
    }

    private void applyTable(Connection c, BatchManifest.TableFile f) throws Exception {
        TargetTable t = TargetTable.from(f.schema());
        String schema = config.schema();
        ensureTable(c, schema, t);

        List<ChangeEvent> events = reader.read(batchDir.resolve(f.path()));
        if (!options.changeHistory()) events = BatchReader.newestPerKey(events);

        try (Statement s = c.createStatement()) {
            s.execute(PostgresSql.createStage(t));
        }
        long copied = ((PGConnection) c.unwrap(PGConnection.class)).getCopyAPI()
                .copyIn(PostgresSql.copyStage(t), new StringReader(copyText(t, events)));

        try (Statement s = c.createStatement()) {
            if (options.changeHistory()) s.executeUpdate(PostgresSql.insertChanges(schema, t));
            int up = s.executeUpdate(PostgresSql.upsert(schema, t, options));
            int del = s.executeUpdate(PostgresSql.delete(schema, t, options));
            s.execute("DROP TABLE " + PostgresSql.stageName(t));
            log.debug("{}: staged {} upserted {} deleted {}", t.sourceTable(), copied, up, del);
        }
    }

    private void ensureTable(Connection c, String schema, TargetTable t) throws SQLException {
        Set<String> known = knownColumns.get(t.name());
        if (known == null) {
            known = existingColumns(c, schema, t.name());
            if (known.isEmpty()) {
                if (!options.createMissingTables()) {
                    throw new IllegalStateException("destination table " + schema + "." + t.name() + " does not exist and createMissingTables is off");
                }
                try (Statement s = c.createStatement()) {
                    // The destination schema is created too (needs CREATE on the database; checked by test_connection).
                    s.execute("CREATE SCHEMA IF NOT EXISTS " + PostgresSql.q(schema));
                    s.execute(PostgresSql.createTable(schema, t, options));
                    if (options.changeHistory()) s.execute(PostgresSql.createChangesTable(schema, t));
                }
                log.info("created destination table {}.{}", schema, t.name());
                known = existingColumns(c, schema, t.name());
            }
            knownColumns.put(t.name(), known);
        }
        // New source columns are added automatically (CLAUDE.md section 8.6). Type changes / drops are not handled here.
        for (Col col : t.columns()) {
            if (!known.contains(col.name())) {
                try (Statement s = c.createStatement()) {
                    s.execute(PostgresSql.addColumn(schema, t.name(), col));
                    if (options.changeHistory()) s.execute(PostgresSql.addColumn(schema, t.name() + "__changes", col));
                }
                log.info("added column {} to {}.{}", col.name(), schema, t.name());
                known.add(col.name());
            }
        }
    }

    private static Set<String> existingColumns(Connection c, String schema, String table) throws SQLException {
        Set<String> out = new HashSet<>();
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT column_name FROM information_schema.columns WHERE table_schema = ? AND table_name = ?")) {
            ps.setString(1, schema);
            ps.setString(2, table);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) out.add(rs.getString(1));
            }
        }
        return out;
    }

    /** COPY text format: tab-separated, \N for NULL, backslash escapes. */
    static String copyText(TargetTable t, List<ChangeEvent> events) {
        StringBuilder sb = new StringBuilder(events.size() * 128);
        for (ChangeEvent e : events) {
            JsonNode row = e.after() != null ? e.after() : e.key(); // deletes only carry the key
            for (Col col : t.columns()) {
                String v = ValueConverter.toText(col.source(), col.type(), row.get(col.name()));
                if (v != null && col.type().kind() == ColumnType.Kind.BINARY) v = "\\x" + v;
                sb.append(v == null ? "\\N" : escape(v)).append('\t');
            }
            sb.append(e.op()).append('\t').append(e.srcPos()).append('\n');
        }
        return sb.toString();
    }

    static String escape(String v) {
        StringBuilder sb = new StringBuilder(v.length() + 8);
        for (int i = 0; i < v.length(); i++) {
            char ch = v.charAt(i);
            switch (ch) {
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> sb.append(ch);
            }
        }
        return sb.toString();
    }

    private Connection connection() throws SQLException {
        if (conn == null || conn.isClosed() || !conn.isValid(5)) {
            closeQuietly();
            conn = DriverManager.getConnection(config.jdbcUrl(), config.user(), config.password());
            conn.setAutoCommit(false);
            try (Statement s = conn.createStatement()) {
                s.execute("SET TIME ZONE 'UTC'");
            }
            conn.commit();
        }
        return conn;
    }

    private static void safeRollback(Connection c) {
        try {
            c.rollback();
        } catch (SQLException ignored) {
            // connection is discarded anyway
        }
    }

    private void closeQuietly() {
        if (conn != null) {
            try {
                conn.close();
            } catch (SQLException ignored) {
                // nothing to do
            }
            conn = null;
        }
    }

    @Override
    public void resetTable(String sourceTable) throws Exception {
        String name = BatchSink.targetName(sourceTable);
        Connection c = connection();
        try (Statement s = c.createStatement()) {
            if (!existingColumns(c, config.schema(), name).isEmpty()) {
                s.execute("TRUNCATE TABLE " + PostgresSql.qualified(config.schema(), name));
                log.info("truncated {}.{} for re-snapshot", config.schema(), name);
            }
            c.commit();
        } catch (Exception e) {
            safeRollback(c);
            throw e;
        }
    }

    /** Uses its own short-lived connection: validation runs on the command thread, not the capture thread. */
    @Override
    public Long countRows(String sourceTable) throws Exception {
        String name = BatchSink.targetName(sourceTable);
        try (Connection c = DriverManager.getConnection(config.jdbcUrl(), config.user(), config.password())) {
            if (existingColumns(c, config.schema(), name).isEmpty()) return null;
            String where = options.deleteMode() == WriteOptions.DeleteMode.SOFT ? " WHERE NOT " + PostgresSql.q(TargetTable.DELETED) : "";
            try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("SELECT count(*) FROM " + PostgresSql.qualified(config.schema(), name) + where)) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    @Override
    public void close() {
        closeQuietly();
    }
}
