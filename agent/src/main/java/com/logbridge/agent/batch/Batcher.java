package com.logbridge.agent.batch;

import com.logbridge.agent.event.ChangeEvent;
import com.logbridge.agent.event.EventNormalizer.Normalized;
import com.logbridge.agent.event.TableSchema;
import java.io.IOException;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Buffers change events per table and flushes all tables together when either the batch interval has passed since
 * the oldest buffered event, or the total buffered events reach the max. Not thread-safe: it is driven only from
 * the Debezium engine thread.
 *
 * <p>All tables flush together (one manifest) so a single source offset can be committed afterwards: the offset is
 * the position of the newest event in the flush, and it is only safe if every older event is already applied.
 */
public final class Batcher {
    private static final Logger log = LoggerFactory.getLogger(Batcher.class);

    private final String pipelineId;
    private final Path batchDir;
    private final Duration interval;
    private final int maxEvents;
    private final BatchFileWriter writer;
    private final BatchSink sink;
    private final Clock clock;

    private final Map<String, List<ChangeEvent>> buffers = new LinkedHashMap<>();
    private final Map<String, TableSchema> schemas = new LinkedHashMap<>();
    private int total;
    private Instant oldest;
    private long flushSeq;
    private boolean keepBatches = true;

    public Batcher(String pipelineId, Path dataDir, Duration interval, int maxEvents, BatchFileWriter writer, BatchSink sink, Clock clock) {
        this.pipelineId = pipelineId;
        this.batchDir = dataDir.resolve("batches").resolve(pipelineId);
        this.interval = interval;
        this.maxEvents = maxEvents;
        this.writer = writer;
        this.sink = sink;
        this.clock = clock;
    }

    public void add(Normalized n) {
        if (total == 0) oldest = clock.instant();
        buffers.computeIfAbsent(n.event().table(), t -> new ArrayList<>()).add(n.event());
        schemas.put(n.event().table(), n.schema()); // newest schema wins; schema changes are handled on Day 4
        total++;
    }

    public int size() {
        return total;
    }

    public boolean shouldFlush() {
        if (total == 0) return false;
        return total >= maxEvents || !clock.instant().isBefore(oldest.plus(interval));
    }

    /** Writes batch files + manifest, then hands the manifest to the sink. Returns null if nothing was buffered. */
    public BatchManifest flush() throws Exception {
        if (total == 0) return null;
        long now = clock.millis();
        String flushId = String.format("%013d-%06d", now, ++flushSeq);
        List<BatchManifest.TableFile> files = new ArrayList<>();
        for (var entry : buffers.entrySet()) {
            String table = entry.getKey();
            List<ChangeEvent> events = entry.getValue();
            Path file = batchDir.resolve(table).resolve(flushId + ".ndjson.gz");
            writer.writeEvents(file, events);
            String min = events.stream().map(ChangeEvent::srcPos).min(String::compareTo).orElseThrow();
            String max = events.stream().map(ChangeEvent::srcPos).max(String::compareTo).orElseThrow();
            files.add(new BatchManifest.TableFile(table, batchDir.relativize(file).toString().replace('\\', '/'), events.size(), min, max, schemas.get(table)));
        }
        BatchManifest manifest = new BatchManifest(flushId, pipelineId, now, files);
        writeManifest(manifest);
        sink.apply(manifest);
        log.info("flushed {} events across {} tables (flush {})", total, files.size(), flushId);
        if (!keepBatches) deleteFiles(manifest);
        buffers.clear();
        total = 0;
        oldest = null;
        return manifest;
    }

    /** Applied batches are no longer needed: a crash before the offset commit replays from the source, not from files. */
    private void deleteFiles(BatchManifest manifest) {
        try {
            for (var f : manifest.files()) java.nio.file.Files.deleteIfExists(batchDir.resolve(f.path()));
            java.nio.file.Files.deleteIfExists(batchDir.resolve("manifests").resolve(manifest.flushId() + ".json"));
        } catch (IOException e) {
            log.warn("could not delete applied batch files for flush {}", manifest.flushId(), e);
        }
    }

    public void setKeepBatches(boolean keep) {
        this.keepBatches = keep;
    }

    private void writeManifest(BatchManifest manifest) throws IOException {
        writer.writeManifest(batchDir.resolve("manifests").resolve(manifest.flushId() + ".json"), manifest);
    }
}
