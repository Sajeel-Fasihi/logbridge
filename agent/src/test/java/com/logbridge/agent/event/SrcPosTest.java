package com.logbridge.agent.event;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;

class SrcPosTest {
    private final ObjectMapper m = new ObjectMapper();

    private ObjectNode source(String snapshot, Long lsn, String sequence) {
        ObjectNode s = m.createObjectNode();
        s.put("snapshot", snapshot);
        if (lsn != null) s.put("lsn", lsn);
        if (sequence != null) s.put("sequence", sequence);
        return s;
    }

    @Test
    void snapshotRowsAreAllZeros() {
        for (String flag : new String[] {"true", "first", "last", "first_in_data_collection", "last_in_data_collection"}) {
            assertEquals(SrcPos.SNAPSHOT, SrcPos.postgres(source(flag, 123L, "[null,\"123\"]")), flag);
        }
    }

    @Test
    void streamingIsFixedWidthCommitThenChange() {
        String p = SrcPos.postgres(source("false", 500L, "[\"400\",\"500\"]"));
        assertEquals(40, p.length());
        assertEquals("00000000000000000400" + "00000000000000000500", p);
    }

    @Test
    void laterTransactionWinsEvenWithLowerChangeLsn() {
        // T1 commits first (lastCommitLsn before it = 100). T2 started earlier, so its change LSN (150) is lower than
        // T1's change (200), but T2 commits after T1 (its lastCommitLsn = T1's commit 250). T2 must sort after T1.
        String t1 = SrcPos.postgres(source("false", 200L, "[\"100\",\"200\"]"));
        String t2 = SrcPos.postgres(source("false", 150L, "[\"250\",\"150\"]"));
        assertTrue(t2.compareTo(t1) > 0);
    }

    @Test
    void anyStreamedChangeBeatsSnapshot() {
        String first = SrcPos.postgres(source("false", 1L, "[null,\"1\"]"));
        assertTrue(first.compareTo(SrcPos.SNAPSHOT) > 0);
    }

    @Test
    void stringOrderMatchesNumericOrderAcrossDigitCounts() {
        String small = SrcPos.postgres(source("false", 9L, "[\"9\",\"9\"]"));
        String big = SrcPos.postgres(source("false", 10L, "[\"10\",\"10\"]"));
        assertTrue(big.compareTo(small) > 0);
    }

    @Test
    void streamingEventWithoutLsnIsRejected() {
        assertThrows(IllegalStateException.class, () -> SrcPos.postgres(source("false", null, null)));
    }
}
