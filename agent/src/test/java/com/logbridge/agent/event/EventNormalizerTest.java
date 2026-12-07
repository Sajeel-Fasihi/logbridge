package com.logbridge.agent.event;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.junit.jupiter.api.Test;

class EventNormalizerTest {
    private final EventNormalizer n = new EventNormalizer(new ObjectMapper());

    static final String KEY = """
            {"schema":{"type":"struct","fields":[{"type":"int64","optional":false,"field":"id"}],"optional":false,"name":"p.public.orders.Key"},
             "payload":{"id":42}}""";

    static String value(String op, String after, String snapshot, String sequence) {
        String rowSchema = """
                {"type":"struct","optional":true,"name":"p.public.orders.Value","field":"%s","fields":[
                  {"type":"int64","optional":false,"field":"id"},
                  {"type":"string","optional":false,"name":"io.debezium.data.VariableScaleDecimal","field":"amount","parameters":{"scale":"2"}},
                  {"type":"int64","optional":false,"name":"io.debezium.time.MicroTimestamp","field":"created_at"}]}""";
        return """
                {"schema":{"type":"struct","name":"p.public.orders.Envelope","fields":[%s,%s,
                   {"type":"struct","field":"source","fields":[]},{"type":"string","field":"op"}]},
                 "payload":{"before":null,"after":%s,
                   "source":{"schema":"public","table":"orders","snapshot":"%s","lsn":500,"sequence":%s,"ts_ms":1765190000000},
                   "op":"%s","ts_ms":1765190000123}}"""
                .formatted(rowSchema.formatted("before"), rowSchema.formatted("after"), after, snapshot, sequence, op);
    }

    @Test
    void normalizesInsertWithSchemaAndKey() {
        var r = n.normalize(KEY, value("c", "{\"id\":42,\"amount\":\"10.50\",\"created_at\":1765190000000000}", "false", "\"[\\\"400\\\",\\\"500\\\"]\""))
                .orElseThrow();
        assertEquals("c", r.event().op());
        assertEquals("public.orders", r.event().table());
        assertEquals(42, r.event().key().get("id").asInt());
        assertEquals("10.50", r.event().after().get("amount").asText());
        assertEquals(1765190000000L, r.event().tsMs());
        assertEquals("00000000000000000400" + "00000000000000000500", r.event().srcPos());

        assertEquals(List.of("id"), r.schema().primaryKey());
        assertEquals(3, r.schema().columns().size());
        var created = r.schema().columns().get(2);
        assertEquals("created_at", created.name());
        assertEquals("io.debezium.time.MicroTimestamp", created.semanticName());
        assertEquals("2", r.schema().columns().get(1).parameters().get("scale"));
    }

    @Test
    void deleteHasNullAfter() {
        var r = n.normalize(KEY, value("d", "null", "false", "\"[\\\"400\\\",\\\"500\\\"]\"")).orElseThrow();
        assertEquals("d", r.event().op());
        assertNull(r.event().after());
        assertEquals(42, r.event().key().get("id").asInt());
    }

    @Test
    void snapshotReadGetsZeroPosition() {
        var r = n.normalize(KEY, value("r", "{\"id\":42,\"amount\":\"1.00\",\"created_at\":1}", "true", "null")).orElseThrow();
        assertEquals(SrcPos.SNAPSHOT, r.event().srcPos());
    }

    @Test
    void heartbeatsAndTombstonesAreSkipped() {
        assertTrue(n.normalize("{\"payload\":{\"serverName\":\"p\"}}", "{\"payload\":{\"ts_ms\":1}}").isEmpty());
        assertTrue(n.normalize(KEY, null).isEmpty());
    }

    @Test
    void tablesWithoutPrimaryKeyFailLoudly() {
        assertThrows(IllegalStateException.class,
                () -> n.normalize(null, value("c", "{\"id\":1,\"amount\":\"1\",\"created_at\":1}", "false", "\"[null,\\\"5\\\"]\"")));
    }
}
