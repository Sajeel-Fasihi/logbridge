package com.logbridge.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.batch.BatchSink;
import com.logbridge.agent.runtime.AgentRuntime;
import com.logbridge.agent.runtime.PipelineManager;
import com.logbridge.agent.runtime.PipelineRunner;
import com.logbridge.agent.spec.PipelineSpec;
import com.logbridge.agent.writer.BatchReader;
import com.logbridge.agent.writer.WriteOptions;
import com.logbridge.agent.writer.postgres.PostgresDestinationConfig;
import com.logbridge.agent.writer.postgres.PostgresWriter;
import com.logbridge.agent.writer.snowflake.SnowflakeConfig;
import com.logbridge.agent.writer.snowflake.SnowflakeWriter;
import java.nio.file.Path;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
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
        ObjectMapper mapper = new ObjectMapper();
        boolean keepBatches = Boolean.parseBoolean(env.getOrDefault("LB_KEEP_BATCHES", "false"));
        String apiUrl = env.get("LB_API_URL");
        String agentToken = env.get("LB_AGENT_TOKEN");
        if (apiUrl != null && !apiUrl.isBlank() && agentToken != null && !agentToken.isBlank()) {
            runManaged(apiUrl.trim(), agentToken.trim(), env, mapper, keepBatches);
        } else {
            runStandalone(env, mapper, keepBatches);
        }
    }

    /** Pipelines, connections and commands come from the control plane; secrets from this process's env. */
    private static void runManaged(String apiUrl, String token, Map<String, String> env, ObjectMapper mapper, boolean keepBatches) throws Exception {
        Path dataDir = Path.of(env.getOrDefault("LB_DATA_DIR", "/data"));
        log.info("logbridge agent {} starting in managed mode (data dir {})", VERSION, dataDir);
        AgentRuntime runtime = new AgentRuntime(apiUrl, token, dataDir, mapper, env::get, keepBatches);
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            log.info("shutdown requested; stopping pipelines (unflushed events will be replayed on restart)");
            runtime.shutdown();
        }, "shutdown"));
        runtime.run();
    }

    /** Day-1/2 mode: one Postgres pipeline configured entirely by LB_* env vars (used by the e2e kill test). */
    private static void runStandalone(Map<String, String> env, ObjectMapper mapper, boolean keepBatches) throws Exception {
        AgentConfig config = AgentConfig.fromEnv(env);
        log.info("logbridge agent {} starting in standalone mode: {}", VERSION, config);
        ObjectNode settings = mapper.createObjectNode();
        settings.put("host", config.sourceHost());
        settings.put("port", config.sourcePort());
        settings.put("database", config.sourceDatabase());
        settings.put("user", config.sourceUser());
        settings.put("passwordEnv", env.getOrDefault("LB_SOURCE_PASSWORD_ENV", "PG_SOURCE_PASSWORD"));
        settings.put("publicationName", config.publicationName());
        settings.put("slotName", config.slotName());
        WriteOptions options = WriteOptions.fromEnv(env);
        PipelineSpec spec = new PipelineSpec(
                config.pipelineId(), 1, "running",
                new PipelineSpec.Endpoint("env", "postgres_source", settings, env::get),
                new PipelineSpec.Endpoint("env", "env_destination", mapper.createObjectNode(), env::get),
                config.tables().stream().map(t -> new PipelineSpec.TableSpec(t, List.of(), List.of(), null)).toList(),
                config.batchIntervalSeconds(), config.maxEventsPerBatch(), options, "initial");
        Path batchDir = config.dataDir().resolve("batches").resolve(config.pipelineId());
        BatchSink sink = destination(env, mapper, batchDir);
        PipelineManager manager = new PipelineManager(config.dataDir(), mapper, env::get, s -> sink, keepBatches, Clock.systemUTC());

        AtomicBoolean shuttingDown = new AtomicBoolean(false);
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            shuttingDown.set(true);
            log.info("shutdown requested; stopping engine (unflushed events will be replayed on restart)");
            manager.stopAll();
        }, "shutdown"));
        manager.runStandalone(spec);
        PipelineRunner runner = manager.runner(spec.pipelineId());
        while (!runner.awaitStopped(1, TimeUnit.SECONDS)) {
            // capture runs on its own thread
        }
        // A failed engine exits non-zero; the container restart policy brings it back and it resumes from offsets.
        // During a signal-driven shutdown the hook is still running, so just return and let the JVM finish it.
        if (!shuttingDown.get()) System.exit(runner.failed() ? 1 : 0);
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
