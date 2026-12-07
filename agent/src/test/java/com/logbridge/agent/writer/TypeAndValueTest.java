package com.logbridge.agent.writer;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.logbridge.agent.event.ChangeEvent;
import com.logbridge.agent.event.TableSchema.Column;
import com.logbridge.agent.writer.ColumnType.Kind;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class TypeAndValueTest {
    private static final JsonNodeFactory J = JsonNodeFactory.instance;

    private static Column col(String type, String semantic, Map<String, String> params) {
        return new Column("c", type, semantic, true, params);
    }

    @Test
    void numericKeepsPrecisionAndScaleFromSourceType() {
        assertEquals(ColumnType.decimal(12, 2), TypeResolver.resolve(col("string", null, Fixtures.src("NUMERIC", "12", "2"))));
    }

    @Test
    void unboundedNumericIsUnboundedDecimal() {
        assertEquals(ColumnType.decimal(null, null), TypeResolver.resolve(col("string", null, Fixtures.src("NUMERIC", "131089", "0"))));
        assertEquals(ColumnType.decimal(null, null), TypeResolver.resolve(col("string", null, Fixtures.src("NUMERIC", "0", "0"))));
    }

    @Test
    void semanticTypesWinOverPhysicalTypes() {
        assertEquals(Kind.DATE, TypeResolver.resolve(col("int32", "io.debezium.time.Date", Map.of())).kind());
        assertEquals(Kind.TIMESTAMP, TypeResolver.resolve(col("int64", "io.debezium.time.MicroTimestamp", Map.of())).kind());
        assertEquals(Kind.TIMESTAMPTZ, TypeResolver.resolve(col("string", "io.debezium.time.ZonedTimestamp", Map.of())).kind());
        assertEquals(Kind.JSON, TypeResolver.resolve(col("string", "io.debezium.data.Json", Map.of())).kind());
        assertEquals(Kind.UUID, TypeResolver.resolve(col("string", "io.debezium.data.Uuid", Map.of())).kind());
        assertEquals(Kind.JSON, TypeResolver.resolve(col("array", null, Map.of())).kind(), "arrays land as JSON");
        assertEquals(Kind.STRING, TypeResolver.resolve(col("string", "io.debezium.data.Enum", Map.of())).kind());
    }

    @Test
    void temporalValuesBecomeIsoText() {
        Column date = col("int32", "io.debezium.time.Date", Map.of());
        assertEquals("2026-12-08", ValueConverter.toText(date, ColumnType.of(Kind.DATE), J.numberNode(20_795)));

        Column micros = col("int64", "io.debezium.time.MicroTimestamp", Map.of());
        assertEquals("2026-12-08T10:15:30.123456",
                ValueConverter.toText(micros, ColumnType.of(Kind.TIMESTAMP), J.numberNode(1_796_724_930_123_456L)));
        assertEquals("1969-12-31T23:59:59.999999",
                ValueConverter.toText(micros, ColumnType.of(Kind.TIMESTAMP), J.numberNode(-1L)), "pre-epoch floors correctly");

        Column millis = col("int64", "io.debezium.time.Timestamp", Map.of());
        assertEquals("1970-01-01T00:00:01.500000", ValueConverter.toText(millis, ColumnType.of(Kind.TIMESTAMP), J.numberNode(1500)));

        Column microTime = col("int64", "io.debezium.time.MicroTime", Map.of());
        assertEquals("10:15:30.000001", ValueConverter.toText(microTime, ColumnType.of(Kind.TIME), J.numberNode(36_930_000_001L)));
    }

    @Test
    void binaryBecomesHexAndNullStaysNull() {
        Column b = col("bytes", null, Map.of());
        assertEquals("00ff10", ValueConverter.toText(b, ColumnType.of(Kind.BINARY), J.textNode("AP8Q")));
        assertNull(ValueConverter.toText(b, ColumnType.of(Kind.BINARY), J.nullNode()));
        assertNull(ValueConverter.toText(b, ColumnType.of(Kind.BINARY), null));
    }

    @Test
    void newestPerKeyKeepsHighestSrcPos() {
        ObjectMapper m = new ObjectMapper();
        var k1 = m.createObjectNode().put("id", 1);
        var k2 = m.createObjectNode().put("id", 2);
        List<ChangeEvent> in = List.of(
                new ChangeEvent("c", "public.t", k1, m.createObjectNode().put("v", "a"), "0".repeat(39) + "1", 0),
                new ChangeEvent("c", "public.t", k2, m.createObjectNode().put("v", "x"), "0".repeat(39) + "2", 0),
                new ChangeEvent("u", "public.t", k1, m.createObjectNode().put("v", "b"), "0".repeat(39) + "3", 0),
                new ChangeEvent("d", "public.t", k2, null, "0".repeat(39) + "4", 0));
        List<ChangeEvent> out = BatchReader.newestPerKey(in);
        assertEquals(2, out.size());
        assertEquals("b", out.get(0).after().get("v").asText());
        assertEquals("d", out.get(1).op());
    }
}
