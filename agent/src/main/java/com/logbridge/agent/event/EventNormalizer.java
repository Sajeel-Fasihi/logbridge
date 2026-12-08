package com.logbridge.agent.event;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;

/**
 * Turns Debezium JSON records (converter schemas enabled) into {@link ChangeEvent}s plus their {@link TableSchema}.
 * Records that are not row changes (heartbeats, transaction markers) yield {@link Optional#empty()}.
 */
public final class EventNormalizer {
    private final ObjectMapper mapper;
    private final Function<JsonNode, String> srcPos;
    private final Function<JsonNode, String> tableName;

    /** Postgres source (standalone mode and existing tests). */
    public EventNormalizer(ObjectMapper mapper) {
        this(mapper, SrcPos::postgres, s -> s.path("schema").asText() + "." + s.path("table").asText());
    }

    public EventNormalizer(ObjectMapper mapper, Function<JsonNode, String> srcPos, Function<JsonNode, String> tableName) {
        this.mapper = mapper;
        this.srcPos = srcPos;
        this.tableName = tableName;
    }

    /**
     * @param snapshot true for rows read by a snapshot (initial or blocking)
     * @param snapshotMarker the raw {@code source.snapshot} value ("first", "last", "last_in_data_collection"...)
     */
    public record Normalized(ChangeEvent event, TableSchema schema, boolean snapshot, String snapshotMarker) {
        public Normalized(ChangeEvent event, TableSchema schema) {
            this(event, schema, false, "false");
        }
    }

    public Optional<Normalized> normalize(String keyJson, String valueJson) {
        if (valueJson == null) return Optional.empty(); // tombstone (disabled in config, but be defensive)
        try {
            JsonNode value = mapper.readTree(valueJson);
            JsonNode payload = value.path("payload");
            String op = payload.path("op").asText(null);
            if (op == null || !(op.equals("r") || op.equals("c") || op.equals("u") || op.equals("d"))) {
                return Optional.empty();
            }
            JsonNode source = payload.path("source");
            String table = tableName.apply(source);

            JsonNode keyNode = keyJson == null ? null : mapper.readTree(keyJson).path("payload");
            if (keyNode == null || !keyNode.isObject() || keyNode.isEmpty()) {
                throw new IllegalStateException("table " + table + " has no primary key; tables without a key are not supported yet");
            }
            JsonNode after = payload.path("after");
            ChangeEvent event = new ChangeEvent(
                    op,
                    table,
                    (ObjectNode) keyNode,
                    after.isObject() ? (ObjectNode) after : null,
                    srcPos.apply(source),
                    source.path("ts_ms").asLong(payload.path("ts_ms").asLong()));

            TableSchema schema = new TableSchema(table, columns(value.path("schema")), keyColumns(mapper.readTree(keyJson).path("schema")));
            return Optional.of(new Normalized(event, schema, SrcPos.isSnapshot(source), source.path("snapshot").asText("false")));
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("could not parse change record", e);
        }
    }

    /** The {@code payload} of a JSON record with schemas enabled (or the whole value if there is no envelope). */
    public JsonNode payload(String valueJson) {
        try {
            JsonNode v = mapper.readTree(valueJson);
            return v.has("payload") ? v.get("payload") : v;
        } catch (Exception e) {
            return mapper.createObjectNode();
        }
    }

    private static List<TableSchema.Column> columns(JsonNode envelopeSchema) {
        List<TableSchema.Column> out = new ArrayList<>();
        for (JsonNode f : envelopeSchema.path("fields")) {
            if (!"after".equals(f.path("field").asText()) && !"before".equals(f.path("field").asText())) continue;
            for (JsonNode c : f.path("fields")) {
                Map<String, String> params = new LinkedHashMap<>();
                c.path("parameters").properties().forEach(e -> params.put(e.getKey(), e.getValue().asText()));
                out.add(new TableSchema.Column(
                        c.path("field").asText(),
                        c.path("type").asText(),
                        c.hasNonNull("name") ? c.get("name").asText() : null,
                        c.path("optional").asBoolean(true),
                        params));
            }
            if (!out.isEmpty()) break; // "before" and "after" share one schema
        }
        return out;
    }

    private static List<String> keyColumns(JsonNode keySchema) {
        List<String> out = new ArrayList<>();
        for (JsonNode f : keySchema.path("fields")) out.add(f.path("field").asText());
        return out;
    }
}
