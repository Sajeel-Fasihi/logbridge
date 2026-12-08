package com.logbridge.agent.batch;

/**
 * Receives each completed flush. Day 2 destination writers implement this (stage, load, MERGE). It must only return
 * normally once the destination has durably committed the batch: source offsets are committed right after.
 * Throwing stops the engine without committing offsets, so the batch is replayed on restart.
 */
@FunctionalInterface
public interface BatchSink {
    void apply(BatchManifest manifest) throws Exception;

    /**
     * Empties the destination copy of a source table before it is re-snapshotted (resync_table, add_tables). Called on
     * the capture thread after every earlier change has been applied and committed. Missing tables are a no-op.
     */
    default void resetTable(String sourceTable) throws Exception {}

    /** Live (non soft-deleted) row count of the destination copy, or null if unsupported or the table is missing. */
    default Long countRows(String sourceTable) throws Exception {
        return null;
    }

    /** Destination table name for a source schema.table (the source schema/database is dropped). */
    static String targetName(String sourceTable) {
        return sourceTable.substring(sourceTable.indexOf('.') + 1);
    }
}
