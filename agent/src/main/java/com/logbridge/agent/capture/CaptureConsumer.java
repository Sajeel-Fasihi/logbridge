package com.logbridge.agent.capture;

import com.logbridge.agent.batch.BatchManifest;
import com.logbridge.agent.batch.Batcher;
import com.logbridge.agent.event.EventNormalizer;
import com.logbridge.agent.event.EventNormalizer.Normalized;
import io.debezium.engine.ChangeEvent;
import io.debezium.engine.DebeziumEngine;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentLinkedQueue;

/**
 * Bridges the Debezium engine to the {@link Batcher} and owns offset commits.
 *
 * <p>Correctness rule (CLAUDE.md section 8.5): a record is marked processed only after the flush containing it has
 * been applied by the sink. Records are held in {@code uncommitted} until then. Because Debezium commits the offset
 * of the newest marked record, and we only ever mark everything up to a completed flush, a crash at any point
 * replays from the last applied flush: at-least-once delivery, made idempotent by the srcPos-guarded MERGE.
 *
 * <p>Heartbeats ({@code heartbeat.interval.ms}) keep this method being called while the source is idle, so a partly
 * filled batch still flushes once the interval passes, and queued re-sync requests are picked up within seconds.
 *
 * <p>Re-sync of a table (resync_table, add_tables): on the capture thread, flush and commit everything buffered, then
 * {@link ResyncAction#run} empties the destination table and asks Debezium for a blocking snapshot of it. Snapshot
 * rows carry the lowest srcPos, so a streamed change applied in between always wins over the older snapshot copy, and
 * every change after the snapshot point is streamed again once the blocking snapshot finishes.
 */
public final class CaptureConsumer implements DebeziumEngine.ChangeConsumer<ChangeEvent<String, String>> {
    private final EventNormalizer normalizer;
    private final Batcher batcher;
    private final Listener listener;
    private final ResyncAction resyncAction;
    private final List<ChangeEvent<String, String>> uncommitted = new ArrayList<>();
    private final ConcurrentLinkedQueue<String> resyncRequests = new ConcurrentLinkedQueue<>();

    /** Observes capture progress (status, metrics). Called on the capture thread; implementations must be quick. */
    public interface Listener {
        default void onEvent(Normalized n) {}

        /** A heartbeat or a streamed (non-snapshot) change was seen: the connector is streaming. */
        default void onStreaming() {}

        default void onApplied(BatchManifest manifest) {}

        /** A Debezium notification (e.g. snapshot progress); {@code payload} has aggregate_type, type, additional_data. */
        default void onNotification(com.fasterxml.jackson.databind.JsonNode payload) {}

        /** Offsets were committed: everything seen so far is applied at the destination. */
        default void onCommitted() {}
    }

    @FunctionalInterface
    public interface ResyncAction {
        void run(List<String> tables) throws Exception;
    }

    public CaptureConsumer(EventNormalizer normalizer, Batcher batcher) {
        this(normalizer, batcher, new Listener() {}, tables -> {
            throw new UnsupportedOperationException("resync is not available in this mode");
        });
    }

    public CaptureConsumer(EventNormalizer normalizer, Batcher batcher, Listener listener, ResyncAction resyncAction) {
        this.normalizer = normalizer;
        this.batcher = batcher;
        this.listener = listener;
        this.resyncAction = resyncAction;
    }

    /** Thread-safe: queues a table for re-sync; it runs on the capture thread at the next batch or heartbeat. */
    public void requestResync(String table) {
        resyncRequests.add(table);
    }

    @Override
    public void handleBatch(List<ChangeEvent<String, String>> records,
                            DebeziumEngine.RecordCommitter<ChangeEvent<String, String>> committer) throws InterruptedException {
        for (ChangeEvent<String, String> r : records) {
            Optional<Normalized> n = normalizer.normalize(r.key(), r.value());
            if (n.isPresent()) {
                batcher.add(n.get());
                listener.onEvent(n.get());
                if (!n.get().snapshot()) listener.onStreaming();
            } else if (r.destination() != null && r.destination().startsWith("__debezium-heartbeat")) {
                listener.onStreaming();
            } else if (com.logbridge.agent.source.Common.NOTIFICATION_TOPIC.equals(r.destination())) {
                // Never commit a notification's offset: it is not a log position. The "snapshot started"
                // notification carries an offset without the in-progress snapshot flag, so committing it made a
                // restart skip an initial snapshot whose rows had not been applied (lost data).
                if (r.value() != null) listener.onNotification(normalizer.payload(r.value()));
                continue;
            }
            uncommitted.add(r);
        }

        if (!resyncRequests.isEmpty()) {
            flush(committer);
            Set<String> tables = new LinkedHashSet<>();
            for (String t; (t = resyncRequests.poll()) != null; ) tables.add(t);
            try {
                resyncAction.run(new ArrayList<>(tables));
            } catch (Exception e) {
                throw new FlushFailedException(e);
            }
            return;
        }

        if (batcher.size() == 0) {
            // Nothing pending (only heartbeats / non-row records): safe to advance the offset right away.
            commitAll(committer);
            return;
        }
        if (batcher.shouldFlush()) flush(committer);
    }

    private void flush(DebeziumEngine.RecordCommitter<ChangeEvent<String, String>> committer) throws InterruptedException {
        if (batcher.size() > 0) {
            BatchManifest m;
            try {
                m = batcher.flush();
            } catch (InterruptedException e) {
                throw e;
            } catch (Exception e) {
                // Do not commit: the engine stops and the batch is replayed from the last committed offset.
                throw new FlushFailedException(e);
            }
            if (m != null) listener.onApplied(m);
        }
        commitAll(committer);
    }

    private void commitAll(DebeziumEngine.RecordCommitter<ChangeEvent<String, String>> committer) throws InterruptedException {
        for (ChangeEvent<String, String> r : uncommitted) committer.markProcessed(r);
        committer.markBatchFinished();
        uncommitted.clear();
        listener.onCommitted();
    }

    public static final class FlushFailedException extends RuntimeException {
        FlushFailedException(Throwable cause) {
            super("batch flush failed; offsets not committed: " + cause.getMessage(), cause);
        }
    }
}
