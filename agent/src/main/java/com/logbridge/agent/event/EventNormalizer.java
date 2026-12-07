package com.logbridge.agent.event;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Turns Debezium JSON records (converter schemas enabled) into {@link ChangeEvent}s plus their {@link TableSchema}.
 * Records that are not row changes (heartbeats, transaction markers) yield {@link Optional#empty()}.
 */
public final class EventNormalizer {
    private final ObjectMapper mapper;

    public EventNormalizer(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    public record Normalized(ChangeEvent event, TableSchema schema) {}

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
            String table = source.path("schema").asText() + "." + source.path("table").asText();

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
                    SrcPos.postgres(source),
                    source.path("ts_ms").asLong(payload.path("ts_ms").asLong()));

            TableSchema schema = new TableSchema(table, columns(value.path("schema")), keyColumns(mapper.readTree(keyJson).path("schema")));
            return Optional.of(new Normalized(event, schema));
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("could not parse change record", e);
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
