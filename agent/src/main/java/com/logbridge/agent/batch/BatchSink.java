package com.logbridge.agent.batch;

/**
 * Receives each completed flush. Day 2 destination writers implement this (stage, load, MERGE). It must only return
 * normally once the destination has durably committed the batch: source offsets are committed right after.
 * Throwing stops the engine without committing offsets, so the batch is replayed on restart.
 */
@FunctionalInterface
public interface BatchSink {
    void apply(BatchManifest manifest) throws Exception;
}
