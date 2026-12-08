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

    public static boolean isSnapshot(JsonNode source) {
        String s = source.path("snapshot").asText("false");
        // "true", "first", "last", "first_in_data_collection", "last_in_data_collection" are initial-snapshot rows.
        return !s.equals("false") && !s.equals("incremental");
    }

    /**
     * MySQL: the binlog is written in commit order, so (binlog file index, event position, row within event) is
     * monotonic in stream order. Debezium's {@code source.pos} is the position of the current row event (not the
     * transaction start), so two statements of one transaction get different positions. Layout:
     * 10-digit file index + 20-digit position + 10-digit row = 40 digits, like Postgres.
     */
    public static String mysql(JsonNode source) {
        if (isSnapshot(source)) return SNAPSHOT;
        String file = source.path("file").asText("");
        int dot = file.lastIndexOf('.');
        if (dot < 0 || dot == file.length() - 1) throw new IllegalStateException("streaming event without a binlog file name");
        long index = Long.parseLong(file.substring(dot + 1));
        long pos = source.path("pos").asLong(-1);
        long row = source.path("row").asLong(0);
        if (pos < 0) throw new IllegalStateException("streaming event without a binlog position");
        return padTo(index, 10) + pad(pos) + padTo(row, 10);
    }

    private static String padTo(long v, int width) {
        String s = Long.toString(v);
        if (s.length() > width) throw new IllegalStateException("value " + v + " does not fit in " + width + " digits");
        return "0".repeat(width - s.length()) + s;
    }

    static String pad(long unsigned) {
        String s = Long.toUnsignedString(unsigned);
        return "0".repeat(20 - s.length()) + s;
    }
}
