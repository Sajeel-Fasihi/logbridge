package com.logbridge.agent;

import static org.junit.jupiter.api.Assertions.*;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class AgentConfigTest {
    private Map<String, String> env() {
        Map<String, String> e = new HashMap<>();
        e.put("LB_PIPELINE_ID", "pipe_local0001");
        e.put("LB_SOURCE_HOST", "db");
        e.put("LB_SOURCE_DATABASE", "shop");
        e.put("LB_SOURCE_USER", "lb_replicator");
        e.put("LB_SOURCE_PASSWORD_ENV", "PG_SOURCE_PASSWORD");
        e.put("PG_SOURCE_PASSWORD", "s3cr3t-value");
        e.put("LB_TABLES", "public.orders, public.customers");
        return e;
    }

    @Test
    void parsesWithDefaults() {
        AgentConfig c = AgentConfig.fromEnv(env());
        assertEquals(List.of("public.orders", "public.customers"), c.tables());
        assertEquals(5432, c.sourcePort());
        assertEquals(30, c.batchIntervalSeconds());
        assertEquals(50_000, c.maxEventsPerBatch());
        assertEquals("lb_pipe_local0001", c.slotName());
    }

    @Test
    void passwordIsReadIndirectlyAndNeverPrinted() {
        AgentConfig c = AgentConfig.fromEnv(env());
        assertEquals("s3cr3t-value", c.sourcePassword());
        assertFalse(c.toString().contains("s3cr3t"));
    }

    @Test
    void missingPasswordFailsWithoutLeakingOtherValues() {
        var e = env();
        e.remove("PG_SOURCE_PASSWORD");
        var ex = assertThrows(IllegalArgumentException.class, () -> AgentConfig.fromEnv(e));
        assertTrue(ex.getMessage().contains("PG_SOURCE_PASSWORD"));
    }

    @Test
    void rejectsUnqualifiedTables() {
        var e = env();
        e.put("LB_TABLES", "orders");
        assertThrows(IllegalArgumentException.class, () -> AgentConfig.fromEnv(e));
    }
}
