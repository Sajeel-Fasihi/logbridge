package com.logbridge.agent.capture;

import com.logbridge.agent.AgentConfig;
import java.nio.file.Path;
import java.util.Properties;

/** Debezium embedded-engine properties for a Postgres source (pgoutput, publication created by the DBA). */
public final class PostgresSourceProperties {
    private PostgresSourceProperties() {}

    public static Properties build(AgentConfig c) {
        Path offsets = c.dataDir().resolve("offsets").resolve(c.pipelineId() + ".dat");
        Properties p = new Properties();
        p.setProperty("name", c.pipelineId());
        p.setProperty("connector.class", "io.debezium.connector.postgresql.PostgresConnector");
        p.setProperty("topic.prefix", c.pipelineId());

        // Offsets on local disk; flushed on every markBatchFinished(), i.e. right after a flush is applied.
        p.setProperty("offset.storage", "org.apache.kafka.connect.storage.FileOffsetBackingStore");
        p.setProperty("offset.storage.file.filename", offsets.toString());
        p.setProperty("offset.flush.interval.ms", "0");

        p.setProperty("database.hostname", c.sourceHost());
        p.setProperty("database.port", Integer.toString(c.sourcePort()));
        p.setProperty("database.user", c.sourceUser());
        p.setProperty("database.password", c.sourcePassword());
        p.setProperty("database.dbname", c.sourceDatabase());

        p.setProperty("plugin.name", "pgoutput");
        p.setProperty("slot.name", c.slotName());
        p.setProperty("publication.name", c.publicationName());
        p.setProperty("publication.autocreate.mode", "disabled");
        p.setProperty("table.include.list", String.join(",", c.tables().stream().map(PostgresSourceProperties::regexQuote).toList()));

        p.setProperty("snapshot.mode", "initial");
        p.setProperty("heartbeat.interval.ms", "5000");
        p.setProperty("tombstones.on.delete", "false");

        // Lossless representations; writers map them to destination types using the column schema.
        p.setProperty("decimal.handling.mode", "string");
        p.setProperty("time.precision.mode", "adaptive_time_microseconds");
        p.setProperty("interval.handling.mode", "string");
        p.setProperty("hstore.handling.mode", "json");
        p.setProperty("binary.handling.mode", "base64");
        // Adds the source column type/length/scale to each field's schema parameters, so writers can recreate
        // NUMERIC(p,s) even though decimals travel as strings.
        p.setProperty("column.propagate.source.type", ".*");

        p.setProperty("converter.schemas.enable", "true");
        p.setProperty("key.converter.schemas.enable", "true");
        p.setProperty("value.converter.schemas.enable", "true");

        p.setProperty("max.batch.size", "4096");
        p.setProperty("max.queue.size", "16384");
        return p;
    }

    /** table.include.list entries are regexes; quote dots so public.orders does not match publicXorders. */
    static String regexQuote(String table) {
        return table.replace(".", "\\.");
    }
}
