package com.logbridge.agent.source;

import com.logbridge.agent.spec.PipelineSpec;
import java.nio.file.Path;
import java.util.Properties;

/** Debezium properties shared by every source connector. */
public final class Common {
    public static final String NOTIFICATION_TOPIC = "__lb_notifications";

    private Common() {}

    public static Path signalFile(String pipelineId, Path dataDir) {
        return dataDir.resolve("signals").resolve(pipelineId + ".jsonl");
    }

    static Properties base(PipelineSpec spec, Path dataDir) {
        Properties p = new Properties();
        p.setProperty("name", spec.pipelineId());
        p.setProperty("topic.prefix", spec.pipelineId());

        // Offsets on local disk; flushed on every markBatchFinished(), i.e. right after a flush is applied.
        p.setProperty("offset.storage", "org.apache.kafka.connect.storage.FileOffsetBackingStore");
        p.setProperty("offset.storage.file.filename", dataDir.resolve("offsets").resolve(spec.pipelineId() + ".dat").toString());
        p.setProperty("offset.flush.interval.ms", "0");

        p.setProperty("snapshot.mode", "no_data".equals(spec.snapshotMode()) ? "no_data" : "initial");
        p.setProperty("heartbeat.interval.ms", "5000");
        p.setProperty("tombstones.on.delete", "false");

        // Lossless representations; writers map them to destination types using the column schema.
        p.setProperty("decimal.handling.mode", "string");
        p.setProperty("time.precision.mode", "adaptive_time_microseconds");
        p.setProperty("binary.handling.mode", "base64");
        // Source column type/length/scale in each field's schema parameters, so NUMERIC(p,s) survives.
        p.setProperty("column.propagate.source.type", ".*");

        // Ad-hoc (blocking) snapshots for resync_table are requested through a file the agent writes.
        p.setProperty("signal.enabled.channels", "file");
        p.setProperty("signal.file", signalFile(spec.pipelineId(), dataDir).toString());
        // Snapshot progress/completion notifications arrive in the record stream (see CaptureConsumer).
        p.setProperty("notification.enabled.channels", "sink");
        p.setProperty("notification.sink.topic.name", NOTIFICATION_TOPIC);

        p.setProperty("converter.schemas.enable", "true");
        p.setProperty("key.converter.schemas.enable", "true");
        p.setProperty("value.converter.schemas.enable", "true");
        p.setProperty("max.batch.size", "4096");
        p.setProperty("max.queue.size", "16384");
        return p;
    }

    /** include/exclude lists are regexes; quote dots so public.orders does not match publicXorders. */
    static String regexQuote(String name) {
        return name.replace(".", "\\.");
    }

    static String pgQualified(String table) {
        String[] parts = table.split("\\.", 2);
        return "\"" + parts[0].replace("\"", "\"\"") + "\".\"" + parts[1].replace("\"", "\"\"") + "\"";
    }

    static String mysqlQualified(String table) {
        String[] parts = table.split("\\.", 2);
        return "`" + parts[0].replace("`", "``") + "`.`" + parts[1].replace("`", "``") + "`";
    }
}
