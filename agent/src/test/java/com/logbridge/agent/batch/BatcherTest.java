package com.logbridge.agent.batch;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.logbridge.agent.event.ChangeEvent;
import com.logbridge.agent.event.EventNormalizer.Normalized;
import com.logbridge.agent.event.TableSchema;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class BatcherTest {
    private final ObjectMapper m = new ObjectMapper();
    @TempDir Path dir;

    /** Manually advanced clock. */
    static final class TestClock extends Clock {
        Instant now = Instant.parse("2026-12-08T10:00:00Z");
        @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }

    private Normalized event(String table, int id, String op, String pos) {
        var key = m.createObjectNode().put("id", id);
        var after = op.equals("d") ? null : m.createObjectNode().put("id", id).put("v", "x" + id);
        var schema = new TableSchema(table, List.of(new TableSchema.Column("id", "int64", null, false, java.util.Map.of())), List.of("id"));
        return new Normalized(new ChangeEvent(op, table, key, after, pos, 1L), schema);
    }

    private static String pos(long n) {
        return String.format("%040d", n);
    }

    @Test
    void flushesOnMaxEvents() throws Exception {
        TestClock clock = new TestClock();
        List<BatchManifest> applied = new ArrayList<>();
        Batcher b = new Batcher("pipe_test0001", dir, Duration.ofSeconds(30), 3, new BatchFileWriter(m), applied::add, clock);
        b.add(event("public.a", 1, "c", pos(1)));
        b.add(event("public.a", 2, "c", pos(2)));
        assertFalse(b.shouldFlush());
        b.add(event("public.b", 1, "c", pos(3)));
        assertTrue(b.shouldFlush());
        BatchManifest mf = b.flush();
        assertEquals(1, applied.size());
        assertEquals(3, mf.totalEvents());
        assertEquals(0, b.size());
        assertNull(b.flush(), "empty flush is a no-op");
    }

    @Test
    void flushesOnIntervalMeasuredFromOldestEvent() {
        TestClock clock = new TestClock();
        Batcher b = new Batcher("pipe_test0001", dir, Duration.ofSeconds(30), 50_000, new BatchFileWriter(m), mf -> {}, clock);
        assertFalse(b.shouldFlush(), "nothing buffered");
        b.add(event("public.a", 1, "c", pos(1)));
        clock.now = clock.now.plusSeconds(29);
        assertFalse(b.shouldFlush());
        clock.now = clock.now.plusSeconds(1);
        assertTrue(b.shouldFlush());
    }

    @Test
    void writesGzipNdjsonPerTableAndManifest() throws Exception {
        TestClock clock = new TestClock();
        Batcher b = new Batcher("pipe_test0001", dir, Duration.ofSeconds(30), 100, new BatchFileWriter(m), mf -> {}, clock);
        b.add(event("public.a", 1, "c", pos(1)));
        b.add(event("public.a", 1, "u", pos(5)));
        b.add(event("public.a", 1, "d", pos(9)));
        BatchManifest mf = b.flush();

        var file = mf.files().get(0);
        assertEquals("public.a", file.table());
        assertEquals(pos(1), file.minSrcPos());
        assertEquals(pos(9), file.maxSrcPos());

        Path base = dir.resolve("batches").resolve("pipe_test0001");
        List<JsonNode> lines = new ArrayList<>();
        try (var r = new BufferedReader(new InputStreamReader(new GZIPInputStream(Files.newInputStream(base.resolve(file.path()))), StandardCharsets.UTF_8))) {
            for (String l; (l = r.readLine()) != null; ) lines.add(m.readTree(l));
        }
        assertEquals(3, lines.size());
        assertEquals("u", lines.get(1).get("op").asText());
        assertTrue(lines.get(2).get("after").isNull());
        assertEquals(pos(9), lines.get(2).get("srcPos").asText());

        Path manifest = base.resolve("manifests").resolve(mf.flushId() + ".json");
        assertTrue(Files.exists(manifest));
        assertEquals(3, m.readTree(manifest.toFile()).path("files").get(0).path("events").asInt());
        try (var s = Files.walk(base)) {
            assertTrue(s.noneMatch(p -> p.toString().endsWith(".tmp")), "no temp files left behind");
        }
    }

    @Test
    void sinkFailureKeepsEventsBuffered() {
        TestClock clock = new TestClock();
        Batcher b = new Batcher("pipe_test0001", dir, Duration.ofSeconds(30), 1, new BatchFileWriter(m),
                mf -> { throw new IllegalStateException("destination down"); }, clock);
        b.add(event("public.a", 1, "c", pos(1)));
        assertThrows(IllegalStateException.class, b::flush);
        assertEquals(1, b.size(), "events stay buffered; offsets were never committed");
    }
}
