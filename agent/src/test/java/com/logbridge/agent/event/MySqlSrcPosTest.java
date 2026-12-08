package com.logbridge.agent.event;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;

class MySqlSrcPosTest {
    private final ObjectMapper m = new ObjectMapper();

    private ObjectNode source(String snapshot, String file, long pos, int row) {
        ObjectNode s = m.createObjectNode();
        s.put("snapshot", snapshot);
        s.put("file", file);
        s.put("pos", pos);
        s.put("row", row);
        return s;
    }

    @Test
    void layoutIsFileIndexPositionRow() {
        String p = SrcPos.mysql(source("false", "mysql-bin.000003", 1234, 2));
        assertEquals(40, p.length());
        assertEquals("0000000003" + "00000000000000001234" + "0000000002", p);
    }

    @Test
    void ordersAcrossRowsEventsAndRotation() {
        String a = SrcPos.mysql(source("false", "binlog.000009", 999_999, 0));
        String b = SrcPos.mysql(source("false", "binlog.000009", 999_999, 1));
        String c = SrcPos.mysql(source("false", "binlog.000009", 1_000_100, 0));
        String d = SrcPos.mysql(source("false", "binlog.000010", 4, 0));
        assertTrue(a.compareTo(b) < 0);
        assertTrue(b.compareTo(c) < 0);
        assertTrue(c.compareTo(d) < 0, "rotation to the next binlog file sorts after any position in the previous one");
    }

    @Test
    void snapshotRowsAreZerosAndBelowAnyStreamedChange() {
        assertEquals(SrcPos.SNAPSHOT, SrcPos.mysql(source("last_in_data_collection", "binlog.000001", 157, 0)));
        assertTrue(SrcPos.SNAPSHOT.compareTo(SrcPos.mysql(source("false", "binlog.000001", 4, 0))) < 0);
    }

    @Test
    void rejectsEventsWithoutPosition() {
        assertThrows(IllegalStateException.class, () -> SrcPos.mysql(source("false", "", 4, 0)));
    }
}
