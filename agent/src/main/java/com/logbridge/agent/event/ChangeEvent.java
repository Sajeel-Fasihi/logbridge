package com.logbridge.agent.event;

import com.fasterxml.jackson.databind.node.ObjectNode;

/**
 * Normalized change event; one NDJSON line in a batch file. Mirrors {@code ChangeEvent} in packages/contracts.
 *
 * @param op     r (snapshot read), c (insert), u (update), d (delete)
 * @param table  schema.table
 * @param key    primary key columns
 * @param after  full row after the change; null for deletes
 * @param srcPos fixed-width, string-comparable source position (see {@link SrcPos})
 * @param tsMs   source commit timestamp in epoch millis
 */
public record ChangeEvent(String op, String table, ObjectNode key, ObjectNode after, String srcPos, long tsMs) {}
