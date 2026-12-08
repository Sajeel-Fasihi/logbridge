package com.logbridge.agent.runtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.batch.BatchFileWriter;
import com.logbridge.agent.batch.BatchManifest;
import com.logbridge.agent.batch.BatchSink;
import com.logbridge.agent.batch.Batcher;
import com.logbridge.agent.capture.CaptureConsumer;
import com.logbridge.agent.event.EventNormalizer;
import com.logbridge.agent.event.EventNormalizer.Normalized;
import com.logbridge.agent.event.SrcPos;
import com.logbridge.agent.source.Common;
import com.logbridge.agent.source.SourceDialect;
import com.logbridge.agent.spec.PipelineSpec;
import io.debezium.engine.ChangeEvent;
import io.debezium.engine.DebeziumEngine;
import io.debezium.engine.format.Json;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.sql.Connection;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Runs one pipeline: a Debezium engine on its own thread feeding a {@link Batcher} and a destination {@link BatchSink}.
 * Tracks what the control plane needs (status, per-table phase and snapshot progress, lag, throughput) and handles
 * re-sync / newly added tables. Everything reported is metadata: no row values leave this class.
 */
public final class PipelineRunner implements CaptureConsumer.Listener {
    private static final Logger log = LoggerFactory.getLogger(PipelineRunner.class);

    private final PipelineSpec spec;
    private final Path dataDir;
    private final ObjectMapper mapper;
    private final BatchSink sink;
    private final boolean keepBatches;
    private final Consumer<ObjectNode> errors;
    private final Clock clock;
    private final SourceDialect dialect;

    private DebeziumEngine<ChangeEvent<String, String>> engine;
    private CaptureConsumer consumer;
    private Thread thread;
    private final CountDownLatch stopped = new CountDownLatch(1);
    private volatile boolean stopRequested;

    // ---- observed state; guarded by `this` ----
    private String status = "starting";
    private String statusMessage;
    private final Map<String, TableStats> tables = new LinkedHashMap<>();
    private Long oldestUnappliedSourceTsMs;
    private long appliedSinceMetric;
    private Instant lastMetricAt;
    private boolean failed;
    /** Tables whose re-sync was signalled to Debezium and has not completed yet. */
    private final Set<String> resyncSignalled = new HashSet<>();
    /** Tables whose re-sync completed; their marker files go once the next offset commit makes it durable. */
    private final Set<String> resyncCompleted = new HashSet<>();

    private static final class TableStats {
        String phase = "pending";
        long snapshotRowsDone;
        long snapshotRowsBuffered;
        String lastSrcPos;
        Instant lastAppliedAt;
        String message;
    }

    public PipelineRunner(PipelineSpec spec, Path dataDir, ObjectMapper mapper, BatchSink sink, boolean keepBatches,
                          Consumer<ObjectNode> errors, Clock clock) {
        this.spec = spec;
        this.dataDir = dataDir;
        this.mapper = mapper;
        this.sink = sink;
        this.keepBatches = keepBatches;
        this.errors = errors;
        this.clock = clock;
        this.dialect = SourceDialect.forType(spec.source().type());
        this.lastMetricAt = clock.instant();
        for (String t : spec.tableNames()) tables.put(t, new TableStats());
    }

    public PipelineSpec spec() {
        return spec;
    }

    public SourceDialect dialect() {
        return dialect;
    }

    /** Starts capture on a new thread. Failures (bad config, unreachable source) are reported, not thrown. */
    public void start() {
        try {
            Files.createDirectories(dataDir.resolve("offsets"));
            Path signal = Common.signalFile(spec.pipelineId(), dataDir);
            Files.createDirectories(signal.getParent());
            if (!Files.exists(signal)) Files.createFile(signal);
            Files.createDirectories(resyncDir());

            boolean hasOffsets = Files.exists(offsetFile()) && Files.size(offsetFile()) > 0;
            List<String> added = newlyAddedTables(hasOffsets);
            for (String t : added) markResync(t);
            List<String> pendingResync = pendingResyncMarkers();
            synchronized (this) {
                for (var e : tables.entrySet()) {
                    if (pendingResync.contains(e.getKey())) e.getValue().phase = "resyncing";
                    else if (hasOffsets) e.getValue().phase = "streaming";
                }
            }

            Properties props = dialect.debeziumProperties(spec, dataDir);
            Batcher batcher = new Batcher(spec.pipelineId(), dataDir, Duration.ofSeconds(spec.batchIntervalSeconds()),
                    spec.maxEventsPerBatch(), new BatchFileWriter(mapper), sink, clock);
            batcher.setKeepBatches(keepBatches);
            consumer = new CaptureConsumer(new EventNormalizer(mapper, dialect::srcPos, dialect::tableName), batcher, this, this::resync);
            for (String t : pendingResync) consumer.requestResync(t);

            engine = DebeziumEngine.create(Json.class)
                    .using(props)
                    .notifying(consumer)
                    .using((success, message, error) -> onEngineStopped(success, message, error))
                    .build();
            thread = new Thread(engine, "capture-" + spec.pipelineId());
            thread.setDaemon(false);
            thread.start();
            log.info("pipeline {} v{} started ({} -> {}, {} tables{})", spec.pipelineId(), spec.configVersion(),
                    spec.source().type(), spec.destination().type(), tables.size(),
                    pendingResync.isEmpty() ? "" : ", re-sync pending for " + pendingResync);
        } catch (Exception e) {
            fail(e);
            stopped.countDown();
        }
    }

    /** Stops capture; unflushed events are replayed from the last committed offset on the next start. */
    public void stop() {
        stopRequested = true;
        try {
            if (engine != null) engine.close();
            stopped.await(60, TimeUnit.SECONDS);
        } catch (Exception e) {
            log.warn("error stopping pipeline {}", spec.pipelineId(), e);
        } finally {
            if (sink instanceof AutoCloseable c) {
                try {
                    c.close();
                } catch (Exception ignored) {
                    // closing a dead connection
                }
            }
        }
    }

    public boolean awaitStopped(long timeout, TimeUnit unit) throws InterruptedException {
        return stopped.await(timeout, unit);
    }

    public synchronized boolean failed() {
        return failed;
    }

    public synchronized String status() {
        return status;
    }

    /** Pausing is reported by the manager; the runner only knows it was stopped. */
    public synchronized void markPaused() {
        status = "paused";
    }

    private void onEngineStopped(boolean success, String message, Throwable error) {
        if (!success && !stopRequested) {
            fail(error != null ? error : new IllegalStateException(message));
        } else {
            log.info("pipeline {} capture stopped: {}", spec.pipelineId(), message);
        }
        stopped.countDown();
    }

    private void fail(Throwable e) {
        String msg = ErrorMasker.describe(e);
        log.error("pipeline {} failed: {}", spec.pipelineId(), msg);
        synchronized (this) {
            failed = true;
            status = "error";
            statusMessage = msg;
        }
        errors.accept(error(null, ErrorMasker.kind(e), msg));
    }

    // ---- re-sync ----

    /** Queues a re-sync. Durable: a marker file makes it survive restarts until the snapshot is applied. */
    public void requestResync(String table) throws IOException {
        if (!tables.containsKey(table)) throw new IllegalArgumentException("table " + table + " is not part of pipeline " + spec.pipelineId());
        markResync(table);
        synchronized (this) {
            TableStats s = tables.get(table);
            s.phase = "resyncing";
            s.snapshotRowsDone = 0;
            s.snapshotRowsBuffered = 0;
            s.message = "re-sync requested";
        }
        if (consumer != null) consumer.requestResync(table);
    }

    /** Capture thread, after all buffered changes are applied and committed. */
    private void resync(List<String> requested) throws Exception {
        for (String t : requested) sink.resetTable(t);
        ObjectNode signal = mapper.createObjectNode();
        signal.put("id", "lb-resync-" + UUID.randomUUID());
        signal.put("type", "execute-snapshot");
        ObjectNode data = signal.putObject("data");
        ArrayNode cols = data.putArray("data-collections");
        for (String t : requested) cols.add(t.replace(".", "\\."));
        data.put("type", "BLOCKING");
        Files.writeString(Common.signalFile(spec.pipelineId(), dataDir), mapper.writeValueAsString(signal) + "\n",
                StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        synchronized (this) {
            resyncSignalled.addAll(requested);
            for (String t : requested) {
                TableStats s = tables.get(t);
                if (s != null) {
                    s.phase = "resyncing";
                    s.message = "destination emptied; snapshot requested";
                }
            }
        }
        log.info("pipeline {}: destination emptied and blocking snapshot requested for {}", spec.pipelineId(), requested);
        nudgeSourceLater();
    }

    /**
     * Debezium reads the signal file every 5 s; nudge the source a little later so the streaming loop has a change to
     * process and can pause for the snapshot even when the source is idle. Off the capture thread: it must not block.
     */
    private void nudgeSourceLater() {
        Thread t = new Thread(() -> {
            try {
                for (int i = 0; i < 3 && !stopRequested; i++) {
                    Thread.sleep(6_000);
                    boolean pending;
                    synchronized (this) {
                        pending = !resyncSignalled.isEmpty();
                    }
                    if (!pending) return;
                    dialect.nudge(spec.source());
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (Exception e) {
                log.warn("pipeline {}: could not nudge the source ({}); the snapshot starts with the next source change",
                        spec.pipelineId(), ErrorMasker.describe(e));
            }
        }, "nudge-" + spec.pipelineId());
        t.setDaemon(true);
        t.start();
    }

    private void markResync(String table) throws IOException {
        Files.createDirectories(resyncDir());
        Path marker = resyncDir().resolve(table);
        if (!Files.exists(marker)) Files.writeString(marker, clock.instant().toString());
    }

    private List<String> pendingResyncMarkers() throws IOException {
        if (!Files.isDirectory(resyncDir())) return List.of();
        try (Stream<Path> s = Files.list(resyncDir())) {
            return s.map(p -> p.getFileName().toString()).filter(tables::containsKey).sorted().toList();
        }
    }

    /** Tables added since the last run (add_tables) need their own snapshot; the initial snapshot is long done. */
    private List<String> newlyAddedTables(boolean hasOffsets) throws IOException {
        Path f = dataDir.resolve("control").resolve(spec.pipelineId() + ".tables.json");
        Files.createDirectories(f.getParent());
        List<String> previous = new ArrayList<>();
        if (Files.exists(f)) mapper.readTree(f.toFile()).forEach(n -> previous.add(n.asText()));
        Files.writeString(f, mapper.writeValueAsString(spec.tableNames()));
        if (!hasOffsets || previous.isEmpty()) return List.of();
        return spec.tableNames().stream().filter(t -> !previous.contains(t)).toList();
    }

    private Path resyncDir() {
        return dataDir.resolve("resync").resolve(spec.pipelineId());
    }

    private Path offsetFile() {
        return dataDir.resolve("offsets").resolve(spec.pipelineId() + ".dat");
    }

    // ---- CaptureConsumer.Listener (capture thread) ----

    @Override
    public synchronized void onEvent(Normalized n) {
        TableStats s = tables.computeIfAbsent(n.event().table(), k -> new TableStats());
        if (n.snapshot()) {
            s.snapshotRowsBuffered++;
            if (!"resyncing".equals(s.phase)) s.phase = "snapshotting";
            if ("starting".equals(status)) status = "snapshotting";
        }
        long ts = n.event().tsMs();
        if (ts > 0 && (oldestUnappliedSourceTsMs == null || ts < oldestUnappliedSourceTsMs)) oldestUnappliedSourceTsMs = ts;
    }

    @Override
    public synchronized void onStreaming() {
        if (!"error".equals(status)) {
            status = "streaming";
            statusMessage = null;
        }
        for (var e : tables.entrySet()) {
            TableStats s = e.getValue();
            // The initial snapshot hands over to streaming before the first heartbeat/streamed change.
            if ("pending".equals(s.phase) || "snapshotting".equals(s.phase)) {
                s.phase = "streaming";
                s.message = null;
            }
        }
    }

    @Override
    public synchronized void onNotification(JsonNode n) {
        String type = n.path("type").asText();
        if (!"Initial Snapshot".equals(n.path("aggregate_type").asText())) return;
        // Blocking (re-sync) snapshots reuse the initial snapshot notifications.
        if ("COMPLETED".equals(type) || "ABORTED".equals(type) || "SKIPPED".equals(type)) {
            for (String t : resyncSignalled) {
                TableStats s = tables.get(t);
                if (s == null) continue;
                if ("COMPLETED".equals(type)) {
                    resyncCompleted.add(t);
                    s.phase = "streaming";
                    s.message = null;
                } else {
                    s.phase = "error";
                    s.message = "re-sync snapshot " + type.toLowerCase() + "; it will be retried on the next restart";
                }
            }
            resyncSignalled.clear();
        }
    }

    @Override
    public synchronized void onApplied(BatchManifest m) {
        Instant now = clock.instant();
        for (BatchManifest.TableFile f : m.files()) {
            TableStats s = tables.computeIfAbsent(f.table(), k -> new TableStats());
            s.snapshotRowsDone += s.snapshotRowsBuffered;
            s.snapshotRowsBuffered = 0;
            if (f.maxSrcPos() != null && !SrcPos.SNAPSHOT.equals(f.maxSrcPos())) s.lastSrcPos = f.maxSrcPos();
            s.lastAppliedAt = now;
            appliedSinceMetric += f.events();
        }
    }

    @Override
    public synchronized void onCommitted() {
        oldestUnappliedSourceTsMs = null;
        for (String t : resyncCompleted) {
            try {
                Files.deleteIfExists(resyncDir().resolve(t));
            } catch (IOException e) {
                log.warn("could not delete resync marker for {}", t, e);
            }
        }
        resyncCompleted.clear();
    }

    // ---- reporting (sync thread) ----

    public synchronized ObjectNode report() {
        ObjectNode r = mapper.createObjectNode();
        r.put("pipelineId", spec.pipelineId());
        r.put("configVersion", spec.configVersion());
        r.put("status", status);
        ArrayNode arr = r.putArray("tables");
        for (var e : tables.entrySet()) {
            if (!spec.tableNames().contains(e.getKey())) continue;
            TableStats s = e.getValue();
            ObjectNode t = arr.addObject();
            t.put("table", e.getKey());
            t.put("phase", "error".equals(status) && !"resyncing".equals(s.phase) ? "error" : s.phase);
            t.put("snapshotRowsDone", s.snapshotRowsDone);
            if (s.lastSrcPos != null) t.put("lastSrcPos", s.lastSrcPos);
            if (s.lastAppliedAt != null) t.put("lastAppliedAt", s.lastAppliedAt.toString());
            String msg = "error".equals(status) ? statusMessage : s.message;
            if (msg != null) t.put("message", msg.length() > 2000 ? msg.substring(0, 2000) : msg);
        }
        return r;
    }

    /** One metric point since the previous call: end-to-end lag and applied throughput. */
    public synchronized ObjectNode metric() {
        Instant now = clock.instant();
        double seconds = Math.max(1, Duration.between(lastMetricAt, now).toMillis() / 1000.0);
        double lag = oldestUnappliedSourceTsMs == null ? 0 : Math.max(0, (now.toEpochMilli() - oldestUnappliedSourceTsMs) / 1000.0);
        ObjectNode m = mapper.createObjectNode();
        m.put("pipelineId", spec.pipelineId());
        m.put("at", now.toString());
        m.put("lagSeconds", Math.round(lag * 10) / 10.0);
        m.put("rowsPerMinute", Math.round(appliedSinceMetric * 60 / seconds));
        m.put("eventsApplied", appliedSinceMetric);
        appliedSinceMetric = 0;
        lastMetricAt = now;
        return m;
    }

    /** Row counts, source vs destination. Counts are taken moments apart, so a busy table can differ by in-flight changes. */
    public List<Map<String, Object>> validate(List<String> requested) {
        List<String> names = requested == null || requested.isEmpty() ? spec.tableNames() : requested;
        List<Map<String, Object>> out = new ArrayList<>();
        try (Connection c = dialect.connect(spec.source())) {
            for (String t : names) {
                Map<String, Object> r = new LinkedHashMap<>();
                r.put("table", t);
                Long src = null, dst = null;
                try {
                    if (!spec.tableNames().contains(t)) throw new IllegalArgumentException("not part of this pipeline");
                    src = dialect.countRows(c, t);
                    dst = sink.countRows(t);
                    r.put("sourceRows", src);
                    r.put("destinationRows", dst);
                    boolean match = src.equals(dst);
                    r.put("match", match);
                    if (dst == null) r.put("message", "destination table does not exist yet");
                    else if (!match) r.put("message", "counts differ by " + Math.abs(src - dst) + "; if the source is busy, re-run when lag is near zero");
                } catch (Exception e) {
                    r.put("sourceRows", src);
                    r.put("destinationRows", dst);
                    r.put("match", false);
                    r.put("message", ErrorMasker.describe(e));
                }
                out.add(r);
            }
        } catch (Exception e) {
            throw new IllegalStateException("could not connect to the source: " + ErrorMasker.describe(e), e);
        }
        return out;
    }

    ObjectNode error(String table, String kind, String message) {
        ObjectNode e = mapper.createObjectNode();
        e.put("pipelineId", spec.pipelineId());
        e.put("id", "err_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16));
        e.put("at", clock.instant().toString());
        if (table != null) e.put("table", table);
        e.put("kind", kind);
        e.put("message", message);
        return e;
    }
}
