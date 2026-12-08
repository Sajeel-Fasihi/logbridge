package com.logbridge.agent.runtime;

import static org.junit.jupiter.api.Assertions.fail;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.spec.PipelineSpec;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.Statement;
import java.time.Clock;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/** Builds control-plane style pipeline/connection JSON and runs a {@link PipelineRunner} against real databases. */
final class RunnerHarness {
    final ObjectMapper mapper = new ObjectMapper();
    final Map<String, String> env = new HashMap<>();
    final List<ObjectNode> errors = new CopyOnWriteArrayList<>();
    final Path dataDir;
    final String pipelineId;
    ObjectNode source;
    ObjectNode destination;

    RunnerHarness(Path dataDir, String pipelineId) {
        this.dataDir = dataDir;
        this.pipelineId = pipelineId;
    }

    ObjectNode connection(String id, String type, ObjectNode settings) {
        ObjectNode c = mapper.createObjectNode();
        c.put("id", id);
        c.put("type", type);
        c.set("settings", settings);
        return c;
    }

    ObjectNode settings() {
        return mapper.createObjectNode();
    }

    PipelineSpec spec(int configVersion, List<String> tables) {
        return spec(configVersion, tables, 1, Map.of());
    }

    /** excludeColumns: table -> excluded column names. */
    PipelineSpec spec(int configVersion, List<String> tables, int batchIntervalSeconds, Map<String, List<String>> excludeColumns) {
        ObjectNode p = mapper.createObjectNode();
        p.put("id", pipelineId);
        p.put("configVersion", configVersion);
        p.put("desiredState", "running");
        p.put("sourceConnectionId", source.path("id").asText());
        p.put("destinationConnectionId", destination.path("id").asText());
        ArrayNode ts = p.putArray("tables");
        for (String t : tables) {
            ObjectNode o = ts.addObject().put("table", t);
            if (excludeColumns.containsKey(t)) {
                ArrayNode ex = o.putArray("excludeColumns");
                excludeColumns.get(t).forEach(ex::add);
            }
        }
        p.putObject("options").put("batchIntervalSeconds", batchIntervalSeconds).put("maxEventsPerBatch", 50_000);
        Map<String, JsonNode> conns = Map.of(source.path("id").asText(), source, destination.path("id").asText(), destination);
        return PipelineSpec.fromControlPlane(p, conns, env::get);
    }

    PipelineRunner start(PipelineSpec spec) {
        var sink = Sinks.create(spec.destination(), spec.writeOptions(), mapper, dataDir.resolve("batches").resolve(spec.pipelineId()));
        PipelineRunner r = new PipelineRunner(spec, dataDir, mapper, sink, false, errors::add, Clock.systemUTC());
        r.start();
        return r;
    }

    static void waitFor(BooleanSupplier cond, String what, int seconds) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
        while (true) {
            try {
                if (cond.getAsBoolean()) return;
            } catch (RuntimeException ignored) {
                // e.g. destination table not created yet
            }
            if (System.nanoTime() > deadline) fail("timed out waiting for " + what);
            Thread.sleep(250);
        }
    }

    static long count(Connection c, String sql) {
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            rs.next();
            return rs.getLong(1);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    /** All rows as text, for an exact source-vs-destination comparison. */
    static List<String> rows(Connection c, String sql) {
        List<String> out = new ArrayList<>();
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            ResultSetMetaData md = rs.getMetaData();
            while (rs.next()) {
                StringBuilder sb = new StringBuilder();
                for (int i = 1; i <= md.getColumnCount(); i++) sb.append(i > 1 ? "|" : "").append(rs.getString(i));
                out.add(sb.toString());
            }
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
        return out;
    }

    static void exec(Connection c, String... sql) throws Exception {
        try (Statement s = c.createStatement()) {
            for (String q : sql) s.execute(q);
        }
    }

    static String phase(PipelineRunner r, String table) {
        for (JsonNode t : r.report().path("tables")) if (t.path("table").asText().equals(table)) return t.path("phase").asText();
        return null;
    }
}
