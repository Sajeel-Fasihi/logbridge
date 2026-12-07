package com.logbridge.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.logbridge.agent.batch.BatchFileWriter;
import com.logbridge.agent.batch.BatchSink;
import com.logbridge.agent.batch.Batcher;
import com.logbridge.agent.capture.CaptureConsumer;
import com.logbridge.agent.capture.PostgresSourceProperties;
import com.logbridge.agent.event.EventNormalizer;
import com.logbridge.agent.writer.BatchReader;
import com.logbridge.agent.writer.WriteOptions;
import com.logbridge.agent.writer.postgres.PostgresDestinationConfig;
import com.logbridge.agent.writer.postgres.PostgresWriter;
import com.logbridge.agent.writer.snowflake.SnowflakeConfig;
import com.logbridge.agent.writer.snowflake.SnowflakeWriter;
import io.debezium.engine.ChangeEvent;
import io.debezium.engine.DebeziumEngine;
import io.debezium.engine.format.Json;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public final class Main {
    private static final Logger log = LoggerFactory.getLogger(Main.class);
    public static final String VERSION = "0.1.0";

    public static void main(String[] args) throws Exception {
        if (args.length > 0 && args[0].equals("check-snowflake")) {
            System.exit(checkSnowflake());
        }
        run();
    }

    /** `logbridge-agent check-snowflake`: connects with the LB_SF_* settings and prints metadata only. */
    private static int checkSnowflake() {
        try {
            SnowflakeConfig cfg = SnowflakeConfig.fromEnv(System.getenv());
            log.info("checking {}", cfg);
            log.info("snowflake connection OK: {}", SnowflakeWriter.check(cfg));
            return 0;
        } catch (Exception e) {
            // Class + message only; JDBC messages do not contain the key or password.
            log.error("snowflake connection FAILED: {}: {}", e.getClass().getSimpleName(), e.getMessage());
            return 1;
        }
    }

    private static void run() throws Exception {
        Map<String, String> env = System.getenv();
        AgentConfig config = AgentConfig.fromEnv(env);
        log.info("logbridge agent {} starting: {}", VERSION, config);
        Files.createDirectories(config.dataDir().resolve("offsets"));

        ObjectMapper mapper = new ObjectMapper();
        Path batchDir = config.dataDir().resolve("batches").resolve(config.pipelineId());
        BatchSink sink = destination(env, mapper, batchDir);

        Batcher batcher = new Batcher(
                config.pipelineId(),
                config.dataDir(),
                Duration.ofSeconds(config.batchIntervalSeconds()),
                config.maxEventsPerBatch(),
                new BatchFileWriter(mapper),
                sink,
                Clock.systemUTC());
        batcher.setKeepBatches(Boolean.parseBoolean(env.getOrDefault("LB_KEEP_BATCHES", "false")));

        CountDownLatch done = new CountDownLatch(1);
        AtomicBoolean failed = new AtomicBoolean(false);
        DebeziumEngine<ChangeEvent<String, String>> engine = DebeziumEngine.create(Json.class)
                .using(PostgresSourceProperties.build(config))
                .notifying(new CaptureConsumer(new EventNormalizer(mapper), batcher))
                .using((success, message, error) -> {
                    if (!success) {
                        failed.set(true);
                        log.error("capture engine stopped: {}", message, error);
                    } else {
                        log.info("capture engine stopped: {}", message);
                    }
                    done.countDown();
                })
                .build();

        ExecutorService executor = Executors.newSingleThreadExecutor(r -> new Thread(r, "capture"));
        AtomicBoolean shuttingDown = new AtomicBoolean(false);
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            shuttingDown.set(true);
            log.info("shutdown requested; stopping engine (unflushed events will be replayed on restart)");
            try {
                engine.close();
                done.await();
                if (sink instanceof AutoCloseable c) c.close();
            } catch (Exception e) {
                log.warn("error during shutdown", e);
            }
        }, "shutdown"));

        executor.execute(engine);
        done.await();
        executor.shutdown();
        // A failed engine exits non-zero; the container restart policy brings it back and it resumes from offsets.
        // During a signal-driven shutdown the hook is still running, so just return and let the JVM finish it.
        if (!shuttingDown.get()) System.exit(failed.get() ? 1 : 0);
    }

    private static BatchSink destination(Map<String, String> env, ObjectMapper mapper, Path batchDir) {
        String type = env.getOrDefault("LB_DEST_TYPE", "none");
        WriteOptions options = WriteOptions.fromEnv(env);
        return switch (type) {
            case "postgres" -> {
                PostgresDestinationConfig cfg = PostgresDestinationConfig.fromEnv(env);
                log.info("destination: {} options={}", cfg, options);
                yield new PostgresWriter(cfg, options, new BatchReader(mapper), batchDir);
            }
            case "snowflake" -> {
                SnowflakeConfig cfg = SnowflakeConfig.fromEnv(env);
                log.info("destination: {} options={}", cfg, options);
                yield new SnowflakeWriter(cfg, options, new BatchReader(mapper), batchDir, mapper);
            }
            case "none" -> {
                log.warn("LB_DEST_TYPE=none: batches are written to disk only");
                yield manifest -> log.info("flush {} ready: {} events", manifest.flushId(), manifest.totalEvents());
            }
            default -> throw new IllegalArgumentException("LB_DEST_TYPE must be postgres, snowflake or none");
        };
    }
}
