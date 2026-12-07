package com.logbridge.agent.event;

import java.util.List;
import java.util.Map;

/**
 * Column metadata taken from the Debezium record schema. Writers use it to create destination tables and to decode
 * logical types (e.g. {@code io.debezium.time.MicroTimestamp} arrives as epoch micros).
 */
public record TableSchema(String table, List<Column> columns, List<String> primaryKey) {

    /**
     * @param type         Kafka Connect type: int8..int64, float32, float64, boolean, string, bytes, struct, array, map
     * @param semanticName Debezium logical type name, e.g. io.debezium.time.Date, or null
     * @param parameters   logical type parameters (e.g. decimal scale), possibly empty
     */
    public record Column(String name, String type, String semanticName, boolean optional, Map<String, String> parameters) {}
}
