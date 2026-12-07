package com.logbridge.agent.capture;

import com.logbridge.agent.batch.Batcher;
import com.logbridge.agent.event.EventNormalizer;
import io.debezium.engine.ChangeEvent;
import io.debezium.engine.DebeziumEngine;
import java.util.ArrayList;
import java.util.List;

/**
 * Bridges the Debezium engine to the {@link Batcher} and owns offset commits.
 *
 * <p>Correctness rule (CLAUDE.md section 8.5): a record is marked processed only after the flush containing it has
 * been applied by the sink. Records are held in {@code uncommitted} until then. Because Debezium commits the offset
 * of the newest marked record, and we only ever mark everything up to a completed flush, a crash at any point
 * replays from the last applied flush: at-least-once delivery, made idempotent by the srcPos-guarded MERGE.
 *
 * <p>Heartbeats ({@code heartbeat.interval.ms}) keep this method being called while the source is idle, so a partly
 * filled batch still flushes once the interval passes.
 */
public final class CaptureConsumer implements DebeziumEngine.ChangeConsumer<ChangeEvent<String, String>> {
    private final EventNormalizer normalizer;
    private final Batcher batcher;
    private final List<ChangeEvent<String, String>> uncommitted = new ArrayList<>();

    public CaptureConsumer(EventNormalizer normalizer, Batcher batcher) {
        this.normalizer = normalizer;
        this.batcher = batcher;
    }

    @Override
    public void handleBatch(List<ChangeEvent<String, String>> records,
                            DebeziumEngine.RecordCommitter<ChangeEvent<String, String>> committer) throws InterruptedException {
        for (ChangeEvent<String, String> r : records) {
            normalizer.normalize(r.key(), r.value()).ifPresent(batcher::add);
            uncommitted.add(r);
        }

        if (batcher.size() == 0) {
            // Nothing pending (only heartbeats / non-row records): safe to advance the offset right away.
            commitAll(committer);
            return;
        }
        if (batcher.shouldFlush()) {
            try {
                batcher.flush();
            } catch (InterruptedException e) {
                throw e;
            } catch (Exception e) {
                // Do not commit: the engine stops and the batch is replayed from the last committed offset.
                throw new FlushFailedException(e);
            }
            commitAll(committer);
        }
    }

    private void commitAll(DebeziumEngine.RecordCommitter<ChangeEvent<String, String>> committer) throws InterruptedException {
        for (ChangeEvent<String, String> r : uncommitted) committer.markProcessed(r);
        committer.markBatchFinished();
        uncommitted.clear();
    }

    public static final class FlushFailedException extends RuntimeException {
        FlushFailedException(Throwable cause) {
            super("batch flush failed; offsets not committed", cause);
        }
    }
}
