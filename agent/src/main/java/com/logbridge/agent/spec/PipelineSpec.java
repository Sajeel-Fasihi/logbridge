package com.logbridge.agent.spec;

import com.fasterxml.jackson.databind.JsonNode;
import com.logbridge.agent.writer.WriteOptions;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * Everything one pipeline needs to run, resolved from the control plane's pipeline + connection DTOs (or from env
 * in standalone mode). Secrets are resolved here from the agent's own environment, by the env var *names* the
 * control plane stores; they never come over the wire.
 */
public record PipelineSpec(
        String pipelineId,
        int configVersion,
        String desiredState,
        Endpoint source,
        Endpoint destination,
        List<TableSpec> tables,
        int batchIntervalSeconds,
        int maxEventsPerBatch,
        WriteOptions writeOptions,
        String snapshotMode) {

    /** A source or destination: `type` is the connection type; settings are the raw (non-secret) settings map. */
    public record Endpoint(String connectionId, String type, JsonNode settings, Function<String, String> env) {
        public String text(String field, String def) {
            JsonNode v = settings.get(field);
            return v == null || v.isNull() ? def : v.asText();
        }

        public int integer(String field, int def) {
            JsonNode v = settings.get(field);
            return v == null || v.isNull() ? def : v.asInt();
        }

        /** Resolves a secret from the agent environment, by the env var name stored in `field`. */
        public String secret(String field) {
            String name = text(field, null);
            if (name == null) return null;
            String v = env.apply(name);
            if (v == null || v.isEmpty()) {
                throw new MissingSecretException("environment variable " + name + " is not set on the agent (" + type + " " + connectionId + ")");
            }
            return v;
        }
    }

    public record TableSpec(String table, List<String> includeColumns, List<String> excludeColumns, String targetName) {}

    public static final class MissingSecretException extends RuntimeException {
        public MissingSecretException(String m) {
            super(m);
        }
    }

    public List<String> tableNames() {
        return tables.stream().map(TableSpec::table).toList();
    }

    public String sourceKind() {
        return switch (source.type()) {
            case "postgres_source" -> "postgres";
            case "mysql_source" -> "mysql";
            default -> throw new IllegalArgumentException("unsupported source type " + source.type());
        };
    }

    /** Builds a spec from a pipeline DTO and the connection DTOs of one sync response. */
    public static PipelineSpec fromControlPlane(JsonNode pipeline, Map<String, JsonNode> connections, Function<String, String> env) {
        JsonNode src = connections.get(pipeline.path("sourceConnectionId").asText());
        JsonNode dst = connections.get(pipeline.path("destinationConnectionId").asText());
        if (src == null || dst == null) throw new IllegalArgumentException("pipeline " + pipeline.path("id").asText() + " references a connection the agent did not receive");
        List<TableSpec> tables = new ArrayList<>();
        for (JsonNode t : pipeline.path("tables")) {
            tables.add(new TableSpec(t.path("table").asText(), strings(t.get("includeColumns")), strings(t.get("excludeColumns")),
                    t.hasNonNull("targetName") ? t.get("targetName").asText() : null));
        }
        JsonNode o = pipeline.path("options");
        WriteOptions w = new WriteOptions(
                "soft".equals(o.path("deleteMode").asText("hard")) ? WriteOptions.DeleteMode.SOFT : WriteOptions.DeleteMode.HARD,
                o.path("changeHistory").asBoolean(false),
                o.path("createMissingTables").asBoolean(true));
        return new PipelineSpec(
                pipeline.path("id").asText(),
                pipeline.path("configVersion").asInt(),
                pipeline.path("desiredState").asText(),
                new Endpoint(src.path("id").asText(), src.path("type").asText(), src.path("settings"), env),
                new Endpoint(dst.path("id").asText(), dst.path("type").asText(), dst.path("settings"), env),
                tables,
                o.path("batchIntervalSeconds").asInt(30),
                o.path("maxEventsPerBatch").asInt(50_000),
                w,
                o.path("snapshotMode").asText("initial"));
    }

    private static List<String> strings(JsonNode arr) {
        if (arr == null || !arr.isArray()) return List.of();
        List<String> out = new ArrayList<>();
        arr.forEach(x -> out.add(x.asText()));
        return out;
    }
}
