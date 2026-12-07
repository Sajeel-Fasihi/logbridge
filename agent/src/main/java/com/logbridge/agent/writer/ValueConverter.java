package com.logbridge.agent.writer;

import com.fasterxml.jackson.databind.JsonNode;
import com.logbridge.agent.event.TableSchema.Column;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.HexFormat;

/**
 * Converts a Debezium-encoded JSON value into a canonical string both destinations accept: ISO-8601 for temporal
 * types, plain decimal text, lowercase hex for binary, JSON text for JSON/arrays. Returns null for SQL NULL.
 */
public final class ValueConverter {
    private static final DateTimeFormatter TS = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSSSSS");
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm:ss.SSSSSS");

    private ValueConverter() {}

    public static String toText(Column column, ColumnType type, JsonNode v) {
        if (v == null || v.isNull() || v.isMissingNode()) return null;
        String semantic = column.semanticName() == null ? "" : column.semanticName();
        return switch (type.kind()) {
            case BOOLEAN -> Boolean.toString(v.asBoolean());
            case INT16, INT32, INT64 -> v.isTextual() ? v.asText() : Long.toString(v.asLong());
            case FLOAT32, FLOAT64 -> v.isTextual() ? v.asText() : floatText(v.asDouble());
            case DECIMAL, STRING, UUID, TIMETZ -> v.asText();
            case TIMESTAMPTZ -> v.asText(); // ZonedTimestamp: ISO-8601 string, always UTC from Debezium
            case BINARY -> HexFormat.of().formatHex(Base64.getDecoder().decode(v.asText()));
            case DATE -> LocalDate.ofEpochDay(v.asLong()).toString();
            case TIME -> switch (semantic) {
                case "io.debezium.time.MicroTime" -> LocalTime.ofNanoOfDay(v.asLong() * 1_000).format(TIME);
                case "io.debezium.time.NanoTime" -> LocalTime.ofNanoOfDay(v.asLong()).format(TIME);
                default -> LocalTime.ofNanoOfDay(v.asLong() * 1_000_000).format(TIME); // millis
            };
            case TIMESTAMP -> switch (semantic) {
                case "io.debezium.time.MicroTimestamp" -> ts(Math.floorDiv(v.asLong(), 1_000_000L), Math.floorMod(v.asLong(), 1_000_000L) * 1_000L);
                case "io.debezium.time.NanoTimestamp" -> ts(Math.floorDiv(v.asLong(), 1_000_000_000L), Math.floorMod(v.asLong(), 1_000_000_000L));
                default -> ts(Math.floorDiv(v.asLong(), 1_000L), Math.floorMod(v.asLong(), 1_000L) * 1_000_000L); // millis
            };
            case INTERVAL -> semantic.equals("io.debezium.time.MicroDuration") ? Duration.ofNanos(v.asLong() * 1_000).toString() : v.asText();
            case JSON -> v.isTextual() ? v.asText() : v.toString();
        };
    }

    private static String ts(long epochSecond, long nanos) {
        return LocalDateTime.ofInstant(Instant.ofEpochSecond(epochSecond, nanos), ZoneOffset.UTC).format(TS);
    }

    private static String floatText(double d) {
        if (Double.isNaN(d)) return "NaN";
        if (Double.isInfinite(d)) return d > 0 ? "Infinity" : "-Infinity";
        return Double.toString(d);
    }
}
