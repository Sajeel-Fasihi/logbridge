package com.logbridge.agent.capture;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.logbridge.agent.AgentConfig;
import com.logbridge.agent.batch.BatchFileWriter;
import com.logbridge.agent.batch.BatchManifest;
import com.logbridge.agent.batch.Batcher;
import com.logbridge.agent.event.EventNormalizer;
import io.debezium.engine.ChangeEvent;
import io.debezium.engine.DebeziumEngine;
import io.debezium.engine.format.Json;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPInputStream;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/** Snapshot + streaming from a real Postgres 16 into batch files. Requires Docker. */
@Tag("integration")
class PostgresCaptureIT {
    @TempDir Path dataDir;

    @Test
    void snapshotThenStreamingProducesOrderedBatchFiles() throws Exception {
        try (var pg = new PostgreSQLContainer(DockerImageName.parse("postgres:16"))
                .withCommand("postgres", "-c", "wal_level=logical", "-c", "max_replication_slots=4", "-c", "max_wal_senders=4")) {
            pg.start();
            try (Connection c = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
                 Statement s = c.createStatement()) {
                s.execute("CREATE TABLE public.items (id bigint PRIMARY KEY, name text, price numeric(10,2))");
                s.execute("INSERT INTO public.items SELECT g, 'item ' || g, g * 1.5 FROM generate_series(1, 100) g");
                s.execute("CREATE PUBLICATION logbridge_pub FOR TABLE public.items");
            }

            Map<String, String> env = new HashMap<>();
            env.put("LB_PIPELINE_ID", "pipe_ittest0001");
            env.put("LB_SOURCE_HOST", pg.getHost());
            env.put("LB_SOURCE_PORT", pg.getMappedPort(5432).toString());
            env.put("LB_SOURCE_DATABASE", pg.getDatabaseName());
            env.put("LB_SOURCE_USER", pg.getUsername());
            env.put("LB_SOURCE_PASSWORD_ENV", "IT_PASSWORD");
            env.put("IT_PASSWORD", pg.getPassword());
            env.put("LB_TABLES", "public.items");
            env.put("LB_DATA_DIR", dataDir.toString());
            AgentConfig config = AgentConfig.fromEnv(env);
            Files.createDirectories(dataDir.resolve("offsets"));

            ObjectMapper m = new ObjectMapper();
            List<BatchManifest> manifests = new CopyOnWriteArrayList<>();
            Batcher batcher = new Batcher(config.pipelineId(), dataDir, Duration.ofSeconds(1), 50_000,
                    new BatchFileWriter(m), manifests::add, Clock.systemUTC());

            var settings = m.createObjectNode()
                    .put("host", config.sourceHost()).put("port", config.sourcePort()).put("database", config.sourceDatabase())
                    .put("user", config.sourceUser()).put("passwordEnv", "IT_PASSWORD").put("slotName", config.slotName());
            var spec = new com.logbridge.agent.spec.PipelineSpec(config.pipelineId(), 1, "running",
                    new com.logbridge.agent.spec.PipelineSpec.Endpoint("c", "postgres_source", settings, env::get),
                    null, List.of(new com.logbridge.agent.spec.PipelineSpec.TableSpec("public.items", List.of(), List.of(), null)),
                    1, 50_000, com.logbridge.agent.writer.WriteOptions.defaults(), "initial");
            var props = new com.logbridge.agent.source.PostgresDialect().debeziumProperties(spec, dataDir);
            props.setProperty("heartbeat.interval.ms", "500");
            DebeziumEngine<ChangeEvent<String, String>> engine = DebeziumEngine.create(Json.class)
                    .using(props)
                    .notifying(new CaptureConsumer(new EventNormalizer(m), batcher))
                    .build();
            ExecutorService ex = Executors.newSingleThreadExecutor();
            ex.execute(engine);
            try {
                waitFor(() -> totalEvents(manifests) >= 100, "snapshot rows");

                try (Connection c = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
                     Statement s = c.createStatement()) {
                    s.execute("INSERT INTO public.items VALUES (101, 'new', 9.99)");
                    s.execute("UPDATE public.items SET price = 1.00 WHERE id = 1");
                    s.execute("DELETE FROM public.items WHERE id = 2");
                }
                waitFor(() -> totalEvents(manifests) >= 103, "streamed changes");
            } finally {
                engine.close();
                ex.shutdown();
                ex.awaitTermination(30, TimeUnit.SECONDS);
            }

            List<Map<String, Object>> events = new ArrayList<>();
            Path base = dataDir.resolve("batches").resolve(config.pipelineId());
            for (BatchManifest mf : manifests) {
                for (var f : mf.files()) {
                    try (var r = new BufferedReader(new InputStreamReader(new GZIPInputStream(Files.newInputStream(base.resolve(f.path()))), StandardCharsets.UTF_8))) {
                        for (String l; (l = r.readLine()) != null; ) {
                            @SuppressWarnings("unchecked") Map<String, Object> e = m.readValue(l, Map.class);
                            events.add(e);
                        }
                    }
                }
            }
            assertEquals(100, events.stream().filter(e -> "r".equals(e.get("op"))).count());
            var streamed = events.stream().filter(e -> !"r".equals(e.get("op"))).toList();
            assertEquals(List.of("c", "u", "d"), streamed.stream().map(e -> e.get("op")).toList());
            String prev = "0".repeat(40);
            for (var e : streamed) {
                String pos = (String) e.get("srcPos");
                assertTrue(pos.compareTo(prev) > 0, "srcPos must increase in stream order");
                prev = pos;
            }
            assertEquals("1.00", ((Map<?, ?>) streamed.get(1).get("after")).get("price"));
            assertNull(streamed.get(2).get("after"));
            assertTrue(Files.exists(dataDir.resolve("offsets").resolve(config.pipelineId() + ".dat")), "offsets committed after flush");
        }
    }

    private static int totalEvents(List<BatchManifest> manifests) {
        return manifests.stream().mapToInt(BatchManifest::totalEvents).sum();
    }

    private static void waitFor(java.util.function.BooleanSupplier cond, String what) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(90);
        while (!cond.getAsBoolean()) {
            if (System.nanoTime() > deadline) fail("timed out waiting for " + what);
            Thread.sleep(200);
        }
    }
}
