package com.logbridge.agent.writer.postgres;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.batch.BatchFileWriter;
import com.logbridge.agent.batch.BatchManifest;
import com.logbridge.agent.event.ChangeEvent;
import com.logbridge.agent.event.TableSchema;
import com.logbridge.agent.writer.BatchReader;
import com.logbridge.agent.writer.Fixtures;
import com.logbridge.agent.writer.WriteOptions;
import com.logbridge.agent.writer.WriteOptions.DeleteMode;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/** Applies hand-built batches to a real Postgres and checks the srcPos guard, deletes and replays. */
@Tag("integration")
class PostgresWriterIT {
    static PostgreSQLContainer pg;
    static final ObjectMapper M = new ObjectMapper();
    @TempDir Path dir;
    int flushes;

    @BeforeAll
    static void start() {
        pg = new PostgreSQLContainer(DockerImageName.parse("postgres:16"));
        pg.start();
    }

    @AfterAll
    static void stop() {
        pg.stop();
    }

    static String pos(long n) {
        return String.format("%040d", n);
    }

    ChangeEvent row(String op, long id, String status, String amount, long p) {
        ObjectNode key = M.createObjectNode().put("id", id);
        ObjectNode after = null;
        if (!op.equals("d")) {
            after = M.createObjectNode().put("id", id).put("customer_id", 7).put("quantity", 2).put("amount", amount)
                    .put("status", status).put("ordered_on", 20_795).put("created_at", "2026-12-08T10:15:30.123456Z");
            after.put("attributes", "{\"gift\": true, \"note\": \"tab\\there\"}");
        }
        return new ChangeEvent(op, "public.orders", key, after, pos(p), 0);
    }

    BatchManifest manifest(List<ChangeEvent> events, TableSchema schema) throws Exception {
        String id = "f" + (++flushes);
        Path file = dir.resolve("public.orders").resolve(id + ".ndjson.gz");
        new BatchFileWriter(M).writeEvents(file, events);
        return new BatchManifest(id, "pipe_test0001", 0, List.of(
                new BatchManifest.TableFile("public.orders", "public.orders/" + id + ".ndjson.gz", events.size(), pos(0), pos(0), schema)));
    }

    PostgresWriter writer(String schema, WriteOptions o) throws Exception {
        try (Connection c = conn(); Statement s = c.createStatement()) {
            s.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE; CREATE SCHEMA " + schema);
        }
        return new PostgresWriter(new PostgresDestinationConfig(pg.getHost(), pg.getMappedPort(5432), pg.getDatabaseName(),
                pg.getUsername(), pg.getPassword(), schema), o, new BatchReader(M), dir);
    }

    static Connection conn() throws Exception {
        return DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
    }

    static List<String> rows(String sql) throws Exception {
        List<String> out = new ArrayList<>();
        try (Connection c = conn(); Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            int n = rs.getMetaData().getColumnCount();
            while (rs.next()) {
                StringBuilder sb = new StringBuilder();
                for (int i = 1; i <= n; i++) sb.append(i > 1 ? "|" : "").append(rs.getString(i));
                out.add(sb.toString());
            }
        }
        return out;
    }

    @Test
    void hardDeleteModeAppliesNewestAndIgnoresReplays() throws Exception {
        try (PostgresWriter w = writer("hard", WriteOptions.defaults())) {
            // Batch 1: snapshot rows, then inserts/updates/deletes; several changes to one key in one batch.
            w.apply(manifest(List.of(
                    row("r", 1, "new", "10.00", 0),
                    row("r", 2, "new", "20.00", 0),
                    row("c", 3, "new", "30.00", 10),
                    row("u", 3, "paid", "31.00", 11),
                    row("u", 1, "paid", "10.50", 12),
                    row("d", 2, null, null, 13)), Fixtures.orders()));
            assertEquals(List.of("1|paid|10.50", "3|paid|31.00"), rows("SELECT id, status, amount FROM hard.orders ORDER BY id"));

            // Replay of older changes (crash before offset commit): must not move rows backwards or resurrect id 2.
            w.apply(manifest(List.of(row("c", 3, "new", "30.00", 10), row("u", 1, "paid", "10.50", 12)), Fixtures.orders()));
            assertEquals(List.of("1|paid|10.50", "3|paid|31.00"), rows("SELECT id, status, amount FROM hard.orders ORDER BY id"));

            // Types survive the round trip: numeric(12,2), date, timestamptz, jsonb with an escaped tab.
            assertEquals(List.of("numeric(12,2)|date|timestamp(6) with time zone|jsonb"), rows("""
                    SELECT format_type(a.atttypid, a.atttypmod), format_type(b.atttypid, b.atttypmod),
                           format_type(c.atttypid, c.atttypmod), format_type(d.atttypid, d.atttypmod)
                    FROM pg_attribute a, pg_attribute b, pg_attribute c, pg_attribute d
                    WHERE a.attrelid = 'hard.orders'::regclass AND a.attname = 'amount'
                      AND b.attrelid = a.attrelid AND b.attname = 'ordered_on'
                      AND c.attrelid = a.attrelid AND c.attname = 'created_at'
                      AND d.attrelid = a.attrelid AND d.attname = 'attributes'"""));
            assertEquals(List.of("2026-12-08|t|tab\there"),
                    rows("SELECT ordered_on, created_at = '2026-12-08T10:15:30.123456Z'::timestamptz, attributes->>'note' FROM hard.orders WHERE id = 1"));

            // Newer delete, then a later re-insert of the same key.
            w.apply(manifest(List.of(row("d", 1, null, null, 20)), Fixtures.orders()));
            w.apply(manifest(List.of(row("c", 1, "new", "99.00", 21)), Fixtures.orders()));
            assertEquals(List.of("1|new|99.00", "3|paid|31.00"), rows("SELECT id, status, amount FROM hard.orders ORDER BY id"));
        }
    }

    @Test
    void softDeleteWithChangeHistory() throws Exception {
        try (PostgresWriter w = writer("soft", new WriteOptions(DeleteMode.SOFT, true, true))) {
            w.apply(manifest(List.of(
                    row("c", 1, "new", "10.00", 1),
                    row("u", 1, "paid", "11.00", 2),
                    row("d", 1, null, null, 3),
                    row("d", 9, null, null, 4)), Fixtures.orders()));
            assertEquals(List.of("1|paid|11.00|t", "9|null|null|t"),
                    rows("SELECT id, status, amount, _lb_deleted FROM soft.orders ORDER BY id"));
            assertEquals(List.of("1|c", "1|u", "1|d", "9|d"),
                    rows("SELECT id, _lb_op FROM soft.orders__changes ORDER BY _lb_src_pos"));

            w.apply(manifest(List.of(row("c", 1, "new", "12.00", 5)), Fixtures.orders()));
            assertEquals(List.of("1|new|12.00|f"), rows("SELECT id, status, amount, _lb_deleted FROM soft.orders WHERE id = 1"));
        }
    }

    @Test
    void missingDestinationSchemaIsCreated() throws Exception {
        try (Connection c = conn(); Statement s = c.createStatement()) {
            s.execute("DROP SCHEMA IF EXISTS fresh_schema CASCADE");
        }
        try (PostgresWriter w = new PostgresWriter(new PostgresDestinationConfig(pg.getHost(), pg.getMappedPort(5432), pg.getDatabaseName(),
                pg.getUsername(), pg.getPassword(), "fresh_schema"), WriteOptions.defaults(), new BatchReader(M), dir)) {
            w.apply(manifest(List.of(row("c", 1, "new", "1.00", 1)), Fixtures.orders()));
            assertEquals(List.of("1|new"), rows("SELECT id, status FROM fresh_schema.orders"));
        }
    }

    @Test
    void newSourceColumnIsAddedAutomatically() throws Exception {
        try (PostgresWriter w = writer("evolve", WriteOptions.defaults())) {
            w.apply(manifest(List.of(row("c", 1, "new", "1.00", 1)), Fixtures.orders()));
            TableSchema base = Fixtures.orders();
            List<TableSchema.Column> cols = new ArrayList<>(base.columns());
            cols.add(new TableSchema.Column("channel", "string", null, true, java.util.Map.of()));
            TableSchema evolved = new TableSchema(base.table(), cols, base.primaryKey());
            ChangeEvent e = row("u", 1, "paid", "1.00", 2);
            e.after().put("channel", "web");
            w.apply(manifest(List.of(e), evolved));
            assertEquals(List.of("1|paid|web"), rows("SELECT id, status, channel FROM evolve.orders"));
        }
    }

    @Test
    void failedFlushRollsBackEveryTable() throws Exception {
        try (PostgresWriter w = writer("atomic", WriteOptions.defaults())) {
            w.apply(manifest(List.of(row("c", 1, "new", "1.00", 1)), Fixtures.orders()));
            // quantity is int4: a value that cannot be cast fails the COPY and must roll back the whole flush.
            ChangeEvent good = row("u", 1, "paid", "2.00", 2);
            ChangeEvent bad = row("c", 2, "new", "3.00", 3);
            bad.after().put("quantity", "not-a-number");
            assertThrows(Exception.class, () -> w.apply(manifest(List.of(good, bad), Fixtures.orders())));
            assertEquals(List.of("1|new"), rows("SELECT id, status FROM atomic.orders"));
            // Writer recovers on the next flush.
            w.apply(manifest(List.of(good), Fixtures.orders()));
            assertEquals(List.of("1|paid"), rows("SELECT id, status FROM atomic.orders"));
        }
    }
}
