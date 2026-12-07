package com.logbridge.agent;

import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Week-1 Day-1 config comes from environment variables. From Day 3 the pipeline config is pulled from the control
 * plane (/v1/agent/sync); secrets stay here either way: the control plane only ever knows the *name* of the env
 * var holding a password ({@code LB_SOURCE_PASSWORD_ENV}), never the value.
 */
public record AgentConfig(
        String pipelineId,
        String sourceHost,
        int sourcePort,
        String sourceDatabase,
        String sourceUser,
        String sourcePassword,
        String publicationName,
        List<String> tables,
        int batchIntervalSeconds,
        int maxEventsPerBatch,
        Path dataDir) {

    private static final Pattern PIPELINE_ID = Pattern.compile("^pipe_[A-Za-z0-9]{8,40}$");

    public static AgentConfig fromEnv(Map<String, String> env) {
        String pipelineId = required(env, "LB_PIPELINE_ID");
        if (!PIPELINE_ID.matcher(pipelineId).matches()) {
            throw new IllegalArgumentException("LB_PIPELINE_ID must look like pipe_<id>");
        }
        String passwordEnv = env.getOrDefault("LB_SOURCE_PASSWORD_ENV", "PG_SOURCE_PASSWORD");
        String password = env.get(passwordEnv);
        if (password == null || password.isEmpty()) {
            throw new IllegalArgumentException("source password env var " + passwordEnv + " is not set");
        }
        List<String> tables = Arrays.stream(required(env, "LB_TABLES").split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
        for (String t : tables) {
            if (!t.matches("^[^.\\s]+\\.[^.\\s]+$")) {
                throw new IllegalArgumentException("LB_TABLES entries must be schema.table, got: " + t);
            }
        }
        return new AgentConfig(
                pipelineId,
                required(env, "LB_SOURCE_HOST"),
                Integer.parseInt(env.getOrDefault("LB_SOURCE_PORT", "5432")),
                required(env, "LB_SOURCE_DATABASE"),
                required(env, "LB_SOURCE_USER"),
                password,
                env.getOrDefault("LB_PUBLICATION", "logbridge_pub"),
                tables,
                Integer.parseInt(env.getOrDefault("LB_BATCH_INTERVAL_SECONDS", "30")),
                Integer.parseInt(env.getOrDefault("LB_MAX_EVENTS_PER_BATCH", "50000")),
                Path.of(env.getOrDefault("LB_DATA_DIR", "/data")));
    }

    /** Replication slot name derived from the pipeline id: stable across restarts, unique per pipeline. */
    public String slotName() {
        return ("lb_" + pipelineId).toLowerCase().replaceAll("[^a-z0-9_]", "_");
    }

    private static String required(Map<String, String> env, String key) {
        String v = env.get(key);
        if (v == null || v.isBlank()) throw new IllegalArgumentException(key + " is required");
        return v.trim();
    }

    /** Never print the password. */
    @Override
    public String toString() {
        return "AgentConfig[pipelineId=" + pipelineId + ", source=" + sourceHost + ":" + sourcePort + "/" + sourceDatabase
                + ", user=" + sourceUser + ", tables=" + tables + ", batchIntervalSeconds=" + batchIntervalSeconds
                + ", maxEventsPerBatch=" + maxEventsPerBatch + ", dataDir=" + dataDir + "]";
    }
}
