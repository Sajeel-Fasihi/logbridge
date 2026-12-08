package com.logbridge.agent.writer.snowflake;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.batch.BatchManifest;
import com.logbridge.agent.batch.BatchSink;
import com.logbridge.agent.event.ChangeEvent;
import com.logbridge.agent.writer.BatchReader;
import com.logbridge.agent.writer.ColumnType;
import com.logbridge.agent.writer.TargetTable;
import com.logbridge.agent.writer.TargetTable.Col;
import com.logbridge.agent.writer.ValueConverter;
import com.logbridge.agent.writer.WriteOptions;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.GZIPOutputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Applies flushes to Snowflake: PUT -> COPY INTO temp table -> (changes) -> MERGE, all tables of a flush inside one
 * transaction. Built and unit-tested now; live-tested once the Snowflake account exists.
 */
public final class SnowflakeWriter implements BatchSink, AutoCloseable {
    private static final Logger log = LoggerFactory.getLogger(SnowflakeWriter.class);

    private final SnowflakeConfig config;
    private final WriteOptions options;
    private final BatchReader reader;
    private final Path batchDir;
    private final SnowflakeSql sql;
    private final ObjectMapper mapper;
    private final Map<String, Set<String>> knownColumns = new HashMap<>();
    private Connection conn;

    public SnowflakeWriter(SnowflakeConfig config, WriteOptions options, BatchReader reader, Path batchDir, ObjectMapper mapper) {
        this.config = config;
        this.options = options;
        this.reader = reader;
        this.batchDir = batchDir;
        this.mapper = mapper;
        this.sql = new SnowflakeSql(config.identifierCase(), config.timestampType());
    }

    /**
     * Two phases, because any DDL in Snowflake implicitly commits an open transaction:
     * 1) outside a transaction, per table: create/alter target tables, create the temp stage table, PUT, COPY INTO;
     * 2) one explicit transaction: change-history inserts and MERGEs for every table, then COMMIT.
     * Phase 1 is safe to repeat; only phase 2 changes the target tables, and it is atomic across tables.
     */
    @Override
    public void apply(BatchManifest manifest) throws Exception {
        Connection c = connection();
        try (Statement s = c.createStatement()) {
            List<TargetTable> loaded = new java.util.ArrayList<>();
            for (BatchManifest.TableFile f : manifest.files()) loaded.add(stageTable(s, manifest.flushId(), f));
            s.execute("BEGIN");
            for (TargetTable t : loaded) {
                String fq = sql.table(config.database(), config.schema(), t.name());
                if (options.changeHistory()) s.execute(sql.insertChanges(sql.table(config.database(), config.schema(), t.name() + "__changes"), t));
                s.execute(sql.merge(fq, t, options));
            }
            s.execute("COMMIT");
        } catch (Exception e) {
            try (Statement s = c.createStatement()) {
                s.execute("ROLLBACK");
            } catch (SQLException ignored) {
                // connection is discarded below
            }
            close();
            knownColumns.clear();
            throw e;
        }
    }

    private TargetTable stageTable(Statement s, String flushId, BatchManifest.TableFile f) throws Exception {
        TargetTable t = TargetTable.from(f.schema());
        String fq = sql.table(config.database(), config.schema(), t.name());
        String fqChanges = sql.table(config.database(), config.schema(), t.name() + "__changes");
        ensureTable(s, fq, fqChanges, t);

        List<ChangeEvent> events = reader.read(batchDir.resolve(f.path()));
        if (!options.changeHistory()) events = BatchReader.newestPerKey(events);
        Path staged = batchDir.resolve("snowflake").resolve(flushId + "-" + t.name() + ".json.gz");
        writeStagedFile(staged, t, events);
        try {
            // One folder per flush AND table: COPY loads every file under the prefix, and a named stage is shared.
            String location = sql.stageLocation(fq, config.namedStage(), "logbridge/" + flushId + "/" + t.name() + "/");
            s.execute(sql.createStageTable(t));
            s.execute(sql.put(staged.toAbsolutePath().toString(), location));
            s.execute(sql.copyInto(t, location));
        } finally {
            Files.deleteIfExists(staged);
        }
        return t;
    }

    /** NDJSON keyed by physical column name, so MATCH_BY_COLUMN_NAME = CASE_SENSITIVE lines up exactly. */
    void writeStagedFile(Path file, TargetTable t, List<ChangeEvent> events) throws IOException {
        Files.createDirectories(file.getParent());
        try (BufferedWriter w = new BufferedWriter(new OutputStreamWriter(new GZIPOutputStream(Files.newOutputStream(file)), StandardCharsets.UTF_8))) {
            for (ChangeEvent e : events) {
                w.write(mapper.writeValueAsString(stagedRow(t, e)));
                w.write('\n');
            }
        }
    }

    ObjectNode stagedRow(TargetTable t, ChangeEvent e) throws IOException {
        JsonNode row = e.after() != null ? e.after() : e.key();
        ObjectNode out = mapper.createObjectNode();
        for (Col col : t.columns()) {
            String v = ValueConverter.toText(col.source(), col.type(), row.get(col.name()));
            String name = sql.physical(col.name());
            if (v == null) out.putNull(name);
            else if (col.type().kind() == ColumnType.Kind.JSON) out.set(name, parseJsonOrString(v)); // VARIANT gets real JSON
            else out.put(name, v);
        }
        out.put(sql.physical(TargetTable.OP), e.op());
        out.put(sql.physical(TargetTable.SRC_POS), e.srcPos());
        return out;
    }

    private JsonNode parseJsonOrString(String v) {
        try {
            return mapper.readTree(v);
        } catch (IOException ex) {
            return mapper.getNodeFactory().textNode(v);
        }
    }

    private void ensureTable(Statement s, String fq, String fqChanges, TargetTable t) throws SQLException {
        Set<String> known = knownColumns.get(t.name());
        if (known == null) {
            if (options.createMissingTables()) {
                s.execute(sql.createTable(fq, t, options));
                if (options.changeHistory()) s.execute(sql.createChangesTable(fqChanges, t));
            }
            known = new HashSet<>();
            try (ResultSet rs = s.executeQuery("SHOW COLUMNS IN TABLE " + fq)) {
                while (rs.next()) known.add(rs.getString("column_name"));
            }
            knownColumns.put(t.name(), known);
        }
        for (Col col : t.columns()) {
            if (!known.contains(sql.physical(col.name()))) {
                s.execute(sql.addColumn(fq, col));
                if (options.changeHistory()) s.execute(sql.addColumn(fqChanges, col));
                known.add(sql.physical(col.name()));
                log.info("added column {} to {}", col.name(), fq);
            }
        }
    }

    @Override
    public void resetTable(String sourceTable) throws Exception {
        String fq = sql.table(config.database(), config.schema(), BatchSink.targetName(sourceTable));
        try (Statement s = connection().createStatement()) {
            s.execute("TRUNCATE TABLE IF EXISTS " + fq);
        }
    }

    @Override
    public Long countRows(String sourceTable) throws Exception {
        String fq = sql.table(config.database(), config.schema(), BatchSink.targetName(sourceTable));
        String where = options.deleteMode() == WriteOptions.DeleteMode.SOFT ? " WHERE NOT " + sql.q(TargetTable.DELETED) : "";
        try (Connection c = DriverManager.getConnection(config.jdbcUrl(), config.jdbcProperties());
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SELECT COUNT(*) FROM " + fq + where)) {
            rs.next();
            return rs.getLong(1);
        } catch (SQLException e) {
            if (e.getErrorCode() == 2003) return null; // object does not exist
            throw e;
        }
    }

    private Connection connection() throws SQLException {
        if (conn == null || conn.isClosed()) {
            conn = DriverManager.getConnection(config.jdbcUrl(), config.jdbcProperties());
            try (Statement s = conn.createStatement()) {
                s.execute("ALTER SESSION SET TIMEZONE = 'UTC'");
            }
        }
        return conn;
    }

    /** Runs the connection check used by `logbridge-agent check-snowflake`. Returns a metadata-only summary. */
    public static String check(SnowflakeConfig config) throws SQLException {
        SnowflakeSql sql = new SnowflakeSql(config.identifierCase(), config.timestampType());
        try (Connection c = DriverManager.getConnection(config.jdbcUrl(), config.jdbcProperties());
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery(sql.connectionCheck())) {
            rs.next();
            return "account=" + rs.getString(1) + " user=" + rs.getString(2) + " role=" + rs.getString(3)
                    + " warehouse=" + rs.getString(4) + " database=" + rs.getString(5) + " schema=" + rs.getString(6)
                    + " version=" + rs.getString(7);
        }
    }

    @Override
    public void close() {
        if (conn != null) {
            try {
                conn.close();
            } catch (SQLException ignored) {
                // nothing to do
            }
            conn = null;
        }
    }
}
