package com.logbridge.agent.runtime;

import static com.logbridge.agent.runtime.RunnerHarness.*;
import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * Postgres -> Postgres through {@link PipelineRunner} (the managed-mode code path): snapshot, streaming, row-count
 * validation, re-sync of a damaged destination table while the source keeps changing, adding a table, restart.
 */
@Tag("integration")
class PostgresPipelineIT {
    @TempDir Path dataDir;

    private static final String ITEMS = "SELECT id, name, price FROM %s ORDER BY id";

    @Test
    void snapshotStreamValidateResyncAndAddTable() throws Exception {
        try (var pg = new PostgreSQLContainer(DockerImageName.parse("postgres:16"))
                .withCommand("postgres", "-c", "wal_level=logical", "-c", "max_replication_slots=4", "-c", "max_wal_senders=4")) {
            pg.start();
            String base = "jdbc:postgresql://" + pg.getHost() + ":" + pg.getMappedPort(5432) + "/";
            try (Connection c = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword())) {
                exec(c, "CREATE DATABASE dst");
                exec(c,
                        "CREATE TABLE public.items (id bigint PRIMARY KEY, name text, price numeric(10,2))",
                        "INSERT INTO public.items SELECT g, 'item ' || g, g * 1.5 FROM generate_series(1, 500) g",
                        "CREATE TABLE public.others (id int PRIMARY KEY, label text)",
                        "INSERT INTO public.others SELECT g, 'o' || g FROM generate_series(1, 10) g",
                        "CREATE PUBLICATION logbridge_pub FOR TABLE public.items, public.others");
            }

            RunnerHarness h = new RunnerHarness(dataDir, "pipe_pgrunner01");
            h.env.put("SRC_PW", pg.getPassword());
            h.env.put("DST_PW", pg.getPassword());
            h.source = h.connection("conn_src", "postgres_source", h.settings()
                    .put("host", pg.getHost()).put("port", pg.getMappedPort(5432)).put("database", pg.getDatabaseName())
                    .put("user", pg.getUsername()).put("passwordEnv", "SRC_PW"));
            h.destination = h.connection("conn_dst", "postgres_destination", h.settings()
                    .put("host", pg.getHost()).put("port", pg.getMappedPort(5432)).put("database", "dst")
                    .put("user", pg.getUsername()).put("passwordEnv", "DST_PW").put("schema", "public"));

            try (Connection src = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
                 Connection dst = DriverManager.getConnection(base + "dst", pg.getUsername(), pg.getPassword())) {

                PipelineRunner r = h.start(h.spec(1, List.of("public.items")));
                waitFor(() -> count(dst, "SELECT count(*) FROM public.items") == 500, "snapshot of items", 120);
                waitFor(() -> "streaming".equals(r.status()), "streaming status", 60);
                assertEquals("streaming", phase(r, "public.items"));
                assertEquals(500, r.report().path("tables").get(0).path("snapshotRowsDone").asLong());

                exec(src, "INSERT INTO public.items VALUES (501, 'new', 9.99)",
                        "UPDATE public.items SET price = 1.00 WHERE id = 1",
                        "DELETE FROM public.items WHERE id = 2");
                waitFor(() -> rows(src, ITEMS.formatted("public.items")).equals(rows(dst, ITEMS.formatted("public.items"))), "streamed changes", 60);

                List<Map<String, Object>> v = r.validate(List.of());
                assertEquals(1, v.size());
                assertEquals(Boolean.TRUE, v.get(0).get("match"), v.toString());
                assertEquals(500L, v.get(0).get("sourceRows"));

                // Damage the destination, then re-sync while the source keeps changing.
                exec(dst, "DELETE FROM public.items WHERE id <= 50", "UPDATE public.items SET name = 'corrupt' WHERE id = 100");
                assertNotEquals(rows(src, ITEMS.formatted("public.items")), rows(dst, ITEMS.formatted("public.items")));
                r.requestResync("public.items");
                assertTrue(Files.exists(dataDir.resolve("resync").resolve("pipe_pgrunner01").resolve("public.items")));
                for (int i = 0; i < 20; i++) {
                    exec(src, "UPDATE public.items SET price = price + 1 WHERE id = " + (200 + i),
                            "INSERT INTO public.items VALUES (" + (600 + i) + ", 'during', 1.00)",
                            "DELETE FROM public.items WHERE id = " + (300 + i));
                    Thread.sleep(100);
                }
                waitFor(() -> rows(src, ITEMS.formatted("public.items")).equals(rows(dst, ITEMS.formatted("public.items"))), "re-sync to converge", 120);
                waitFor(() -> "streaming".equals(phase(r, "public.items")), "resync phase to finish", 60);
                waitFor(() -> !Files.exists(dataDir.resolve("resync").resolve("pipe_pgrunner01").resolve("public.items")), "resync marker removed", 60);
                assertTrue(h.errors.isEmpty(), h.errors.toString());

                // add_tables: new config version with another table; only the new table is snapshotted.
                r.stop();
                PipelineRunner r2 = h.start(h.spec(2, List.of("public.items", "public.others")));
                waitFor(() -> count(dst, "SELECT count(*) FROM public.others") == 10, "snapshot of the added table", 120);
                exec(src, "UPDATE public.items SET name = 'after restart' WHERE id = 3", "INSERT INTO public.others VALUES (11, 'o11')");
                waitFor(() -> rows(src, ITEMS.formatted("public.items")).equals(rows(dst, ITEMS.formatted("public.items")))
                        && count(dst, "SELECT count(*) FROM public.others") == 11, "changes after restart", 60);
                assertTrue(r2.validate(List.of()).stream().allMatch(x -> Boolean.TRUE.equals(x.get("match"))));
                var metric = r2.metric();
                assertTrue(metric.path("lagSeconds").asDouble() >= 0);
                r2.stop();
                assertTrue(h.errors.isEmpty(), h.errors.toString());
            }
        }
    }
}
