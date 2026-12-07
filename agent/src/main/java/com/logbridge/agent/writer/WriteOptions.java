package com.logbridge.agent.writer;

import java.util.Map;

/** Per-pipeline write behaviour (mirrors PipelineOptions in packages/contracts). */
public record WriteOptions(DeleteMode deleteMode, boolean changeHistory, boolean createMissingTables) {
    public enum DeleteMode { HARD, SOFT }

    public static WriteOptions defaults() {
        return new WriteOptions(DeleteMode.HARD, false, true);
    }

    public static WriteOptions fromEnv(Map<String, String> env) {
        return new WriteOptions(
                DeleteMode.valueOf(env.getOrDefault("LB_DELETE_MODE", "hard").toUpperCase()),
                Boolean.parseBoolean(env.getOrDefault("LB_CHANGE_HISTORY", "false")),
                Boolean.parseBoolean(env.getOrDefault("LB_CREATE_MISSING_TABLES", "true")));
    }
}
