package com.logbridge.agent.runtime;

import static com.logbridge.agent.runtime.RunnerHarness.*;
import static org.junit.jupiter.api.Assertions.*;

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
 * Regression: when the destination rejects the initial snapshot, offsets must not advance. After the destination is
 * fixed and the pipeline restarts (as the manager does after a failure), every snapshot row must arrive.
 */
@Tag("integration")
class FailedFlushIT {
    @TempDir Path dataDir;

    @Test
    void snapshotIsNotLostWhenTheDestinationFailsUntilFixed() throws Exception {
        try (var pg = new PostgreSQLContainer(DockerImageName.parse("postgres:16"))
                .withCommand("postgres", "-c", "wal_level=logical", "-c", "max_replication_slots=4", "-c", "max_wal_senders=4")) {
            pg.start();
            String base = "jdbc:postgresql://" + pg.getHost() + ":" + pg.getMappedPort(5432) + "/";
            try (Connection c = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword())) {
                exec(c, "CREATE DATABASE dst",
                        "CREATE TABLE public.items (id bigint PRIMARY KEY, name text, price numeric(10,2))",
                        "INSERT INTO public.items SELECT g, 'item ' || g, g * 1.5 FROM generate_series(1, 20000) g",
                        "CREATE TABLE public.people (id bigint PRIMARY KEY, email text, full_name text)",
                        "INSERT INTO public.people SELECT g, 'p' || g || '@x.test', 'name ' || g FROM generate_series(1, 5000) g",
                        "CREATE PUBLICATION logbridge_pub FOR TABLE public.items, public.people");
            }
            RunnerHarness h = new RunnerHarness(dataDir, "pipe_failflush01");
            h.env.put("PW", pg.getPassword());
            h.source = h.connection("conn_src", "postgres_source", h.settings()
                    .put("host", pg.getHost()).put("port", pg.getMappedPort(5432)).put("database", pg.getDatabaseName())
                    .put("user", pg.getUsername()).put("passwordEnv", "PW"));
            h.destination = h.connection("conn_dst", "postgres_destination", h.settings()
                    .put("host", pg.getHost()).put("port", pg.getMappedPort(5432)).put("database", "dst")
                    .put("user", pg.getUsername()).put("passwordEnv", "PW").put("schema", "public"));

            try (Connection src = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
                 Connection dst = DriverManager.getConnection(base + "dst", pg.getUsername(), pg.getPassword())) {
                // A read-only destination: creating the first table fails (like a missing schema or a missing grant).
                exec(dst, "ALTER DATABASE dst SET default_transaction_read_only = on");

                // Fail, get restarted, fail again: heartbeats keep arriving the whole time.
                for (int attempt = 0; attempt < 2; attempt++) {
                    PipelineRunner r = h.start(h.spec(2, List.of("public.people", "public.items"), 5, Map.of("public.people", List.of("email"))));
                    waitFor(r::failed, "flush failure (attempt " + attempt + ")", 120);
                    Thread.sleep(12_000);
                    r.stop();
                }
                assertFalse(h.errors.isEmpty());

                exec(dst, "ALTER DATABASE dst SET default_transaction_read_only = off");
                exec(src, "INSERT INTO public.items VALUES (20001, 'after fix', 1.00)");
                PipelineRunner r = h.start(h.spec(2, List.of("public.people", "public.items"), 5, Map.of("public.people", List.of("email"))));
                String q = "SELECT id, name, price FROM public.items ORDER BY id";
                waitFor(() -> rows(src, q).equals(rows(dst, q)), "every snapshot row after the destination is fixed", 180);
                assertEquals(5000, count(dst, "SELECT count(*) FROM public.people"));
                r.stop();
            }
        }
    }
}
