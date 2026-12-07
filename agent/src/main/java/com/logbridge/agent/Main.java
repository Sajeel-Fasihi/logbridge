package com.logbridge.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.logbridge.agent.batch.BatchFileWriter;
import com.logbridge.agent.batch.Batcher;
import com.logbridge.agent.capture.CaptureConsumer;
import com.logbridge.agent.capture.PostgresSourceProperties;
import com.logbridge.agent.event.EventNormalizer;
import io.debezium.engine.ChangeEvent;
import io.debezium.engine.DebeziumEngine;
import io.debezium.engine.format.Json;
import java.nio.file.Files;
import java.time.Clock;
import java.time.Duration;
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
        AgentConfig config = AgentConfig.fromEnv(System.getenv());
        log.info("logbridge agent {} starting: {}", VERSION, config);
        Files.createDirectories(config.dataDir().resolve("offsets"));

        ObjectMapper mapper = new ObjectMapper();
        Batcher batcher = new Batcher(
                config.pipelineId(),
                config.dataDir(),
                Duration.ofSeconds(config.batchIntervalSeconds()),
                config.maxEventsPerBatch(),
                new BatchFileWriter(mapper),
                // Day 1: batch files only. Day 2 plugs the destination writer in here.
                manifest -> log.info("flush {} ready: {} events", manifest.flushId(), manifest.totalEvents()),
                Clock.systemUTC());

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
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            log.info("shutdown requested; stopping engine (unflushed events will be replayed on restart)");
            try {
                engine.close();
                done.await();
            } catch (Exception e) {
                log.warn("error during shutdown", e);
            }
        }, "shutdown"));

        executor.execute(engine);
        done.await();
        executor.shutdown();
        System.exit(failed.get() ? 1 : 0);
    }
}
