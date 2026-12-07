package com.logbridge.agent.writer;

import com.logbridge.agent.event.TableSchema.Column;
import com.logbridge.agent.writer.ColumnType.Kind;
import java.util.Locale;

/**
 * Maps a Debezium column schema to a {@link ColumnType}. Debezium's logical type name decides first (dates, times,
 * JSON...). Because decimals arrive as strings ({@code decimal.handling.mode=string}), the source column type that
 * Debezium propagates ({@code column.propagate.source.type}) is used to recover DECIMAL(p,s).
 */
public final class TypeResolver {
    public static final String SRC_TYPE = "__debezium.source.column.type";
    public static final String SRC_LENGTH = "__debezium.source.column.length";
    public static final String SRC_SCALE = "__debezium.source.column.scale";

    /** Postgres reports unbounded numeric with this (or 0) as the length. */
    private static final int MAX_DECLARED_PRECISION = 1000;

    private TypeResolver() {}

    public static ColumnType resolve(Column c) {
        String semantic = c.semanticName();
        if (semantic != null) {
            switch (semantic) {
                case "io.debezium.time.Date", "org.apache.kafka.connect.data.Date" -> { return ColumnType.of(Kind.DATE); }
                case "io.debezium.time.Time", "io.debezium.time.MicroTime", "io.debezium.time.NanoTime",
                     "org.apache.kafka.connect.data.Time" -> { return ColumnType.of(Kind.TIME); }
                case "io.debezium.time.ZonedTime" -> { return ColumnType.of(Kind.TIMETZ); }
                case "io.debezium.time.Timestamp", "io.debezium.time.MicroTimestamp", "io.debezium.time.NanoTimestamp",
                     "org.apache.kafka.connect.data.Timestamp" -> { return ColumnType.of(Kind.TIMESTAMP); }
                case "io.debezium.time.ZonedTimestamp" -> { return ColumnType.of(Kind.TIMESTAMPTZ); }
                case "io.debezium.time.Year" -> { return ColumnType.of(Kind.INT32); }
                case "io.debezium.time.Interval", "io.debezium.time.MicroDuration" -> { return ColumnType.of(Kind.INTERVAL); }
                case "io.debezium.data.Json" -> { return ColumnType.of(Kind.JSON); }
                case "io.debezium.data.Uuid" -> { return ColumnType.of(Kind.UUID); }
                case "io.debezium.data.Bits" -> { return ColumnType.of(Kind.BINARY); }
                case "io.debezium.data.VariableScaleDecimal", "org.apache.kafka.connect.data.Decimal" -> { return decimalFromSource(c); }
                default -> { /* Enum, Xml, geometry...: fall through to the physical type */ }
            }
        }
        String srcType = c.parameters().getOrDefault(SRC_TYPE, "").toUpperCase(Locale.ROOT);
        return switch (c.type()) {
            case "boolean" -> ColumnType.of(Kind.BOOLEAN);
            case "int8", "int16" -> ColumnType.of(Kind.INT16);
            case "int32" -> ColumnType.of(Kind.INT32);
            case "int64" -> ColumnType.of(Kind.INT64);
            case "float32" -> ColumnType.of(Kind.FLOAT32);
            case "float64" -> ColumnType.of(Kind.FLOAT64);
            case "bytes" -> ColumnType.of(Kind.BINARY);
            case "string" -> {
                if (srcType.equals("NUMERIC") || srcType.equals("DECIMAL") || srcType.equals("MONEY")) yield decimalFromSource(c);
                yield new ColumnType(Kind.STRING, null, null, parseInt(c.parameters().get(SRC_LENGTH)));
            }
            // Arrays, maps, structs and anything unknown land as JSON so nothing is lost.
            default -> ColumnType.of(Kind.JSON);
        };
    }

    private static ColumnType decimalFromSource(Column c) {
        Integer p = parseInt(c.parameters().get(SRC_LENGTH));
        Integer s = parseInt(c.parameters().get(SRC_SCALE));
        if (s == null) s = parseInt(c.parameters().get("scale"));
        if (p == null || p <= 0 || p > MAX_DECLARED_PRECISION) return ColumnType.decimal(null, null);
        return ColumnType.decimal(p, s == null ? 0 : s);
    }

    private static Integer parseInt(String s) {
        if (s == null || s.isBlank()) return null;
        try {
            return Integer.parseInt(s.trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
