package com.logbridge.agent.writer;

/**
 * Destination-neutral column type. Resolved once from the Debezium column schema by {@link TypeResolver}; each
 * destination dialect maps it to its own SQL type.
 *
 * @param precision for DECIMAL: total digits, null when the source column is unbounded
 * @param scale     for DECIMAL: digits after the point, null when unbounded
 * @param length    for STRING: declared max length when known (informational), else null
 */
public record ColumnType(Kind kind, Integer precision, Integer scale, Integer length) {

    public enum Kind {
        BOOLEAN, INT16, INT32, INT64, FLOAT32, FLOAT64, DECIMAL, STRING, BINARY,
        DATE, TIME, TIMETZ, TIMESTAMP, TIMESTAMPTZ, JSON, UUID, INTERVAL
    }

    public static ColumnType of(Kind kind) {
        return new ColumnType(kind, null, null, null);
    }

    public static ColumnType decimal(Integer precision, Integer scale) {
        return new ColumnType(Kind.DECIMAL, precision, scale, null);
    }
}
