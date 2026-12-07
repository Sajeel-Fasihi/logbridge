package com.logbridge.agent.event;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * Builds {@code _lb_src_pos}: a 40-digit string whose lexicographic order equals the order changes were committed
 * on the source. Destination MERGEs only apply an incoming row when its srcPos is greater than the stored one, which
 * makes replays after a crash harmless.
 *
 * <p>Postgres: pgoutput streams transactions in commit order. Debezium's {@code source.sequence} is
 * {@code ["<lastCommitLsn>","<lsn>"]}; lastCommitLsn only grows from one transaction to the next and lsn grows
 * within a transaction, so (lastCommitLsn, lsn) is monotonic in stream order. Using the change LSN alone would be
 * wrong: a long transaction can contain a change whose LSN is lower than a change in a transaction that committed
 * before it.
 *
 * <p>Snapshot rows get all zeros: every streamed change for the same key committed after the snapshot point, so
 * it must always win over the snapshot copy.
 */
public final class SrcPos {
    public static final String SNAPSHOT = "0".repeat(40);
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private SrcPos() {}

    public static String postgres(JsonNode source) {
        if (isSnapshot(source)) return SNAPSHOT;
        long lastCommitLsn = 0;
        long lsn = source.path("lsn").asLong(0);
        String seq = source.path("sequence").asText(null);
        if (seq != null && !seq.isEmpty()) {
            try {
                JsonNode arr = MAPPER.readTree(seq);
                if (arr.isArray() && arr.size() == 2) {
                    if (!arr.get(0).isNull()) lastCommitLsn = Long.parseUnsignedLong(arr.get(0).asText());
                    if (!arr.get(1).isNull()) lsn = Long.parseUnsignedLong(arr.get(1).asText());
                }
            } catch (Exception e) {
                throw new IllegalStateException("unparseable source.sequence: " + seq, e);
            }
        }
        if (lsn <= 0) throw new IllegalStateException("streaming event without an LSN");
        return pad(lastCommitLsn) + pad(lsn);
    }

    static boolean isSnapshot(JsonNode source) {
        String s = source.path("snapshot").asText("false");
        // "true", "first", "last", "first_in_data_collection", "last_in_data_collection" are initial-snapshot rows.
        return !s.equals("false") && !s.equals("incremental");
    }

    static String pad(long unsigned) {
        String s = Long.toUnsignedString(unsigned);
        return "0".repeat(20 - s.length()) + s;
    }
}
