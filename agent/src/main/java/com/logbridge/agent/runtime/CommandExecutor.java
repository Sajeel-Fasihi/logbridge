package com.logbridge.agent.runtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.source.SourceDialect;
import com.logbridge.agent.spec.PipelineSpec;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Function;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Runs control-plane commands off the sync thread and queues their results for the next sync. Results carry
 * metadata only (table names, counts, check outcomes): never row values or secrets.
 */
public final class CommandExecutor {
    private static final Logger log = LoggerFactory.getLogger(CommandExecutor.class);

    private final ObjectMapper mapper;
    private final PipelineManager manager;
    private final Function<String, String> env;
    private final ExecutorService pool = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "commands");
        t.setDaemon(true);
        return t;
    });
    private final ConcurrentLinkedQueue<ObjectNode> results = new ConcurrentLinkedQueue<>();

    public CommandExecutor(ObjectMapper mapper, PipelineManager manager, Function<String, String> env) {
        this.mapper = mapper;
        this.manager = manager;
        this.env = env;
    }

    /**
     * @param connections connection DTOs from the same sync response, by id
     * @param pipelines   pipeline DTOs from the same sync response (to find the tables a prerequisite check covers)
     */
    public void submit(JsonNode command, Map<String, JsonNode> connections, JsonNode pipelines) {
        String id = command.path("id").asText();
        String type = command.path("type").asText();
        // Pause/resume/resync touch the running pipeline and must not wait behind slow metadata queries.
        if (type.equals("pause") || type.equals("resume")) {
            // Desired state already changed in the pipeline config; the manager reconciles it on this sync.
            results.add(result(id, true, type + " applied via desired state", null));
            return;
        }
        if (type.equals("resync_table")) {
            results.add(resync(id, command));
            return;
        }
        pool.submit(() -> {
            try {
                results.add(run(id, type, command, connections, pipelines));
            } catch (Exception e) {
                log.warn("command {} ({}) failed: {}", id, type, ErrorMasker.describe(e));
                results.add(result(id, false, ErrorMasker.describe(e), null));
            }
        });
    }

    private ObjectNode resync(String id, JsonNode command) {
        String pipelineId = command.path("pipelineId").asText();
        String table = command.path("table").asText();
        PipelineRunner r = manager.runner(pipelineId);
        if (r == null) return result(id, false, "pipeline " + pipelineId + " is not running on this agent", null);
        try {
            r.requestResync(table);
            return result(id, true, "re-sync of " + table + " started", null);
        } catch (Exception e) {
            return result(id, false, ErrorMasker.describe(e), null);
        }
    }

    private ObjectNode run(String id, String type, JsonNode command, Map<String, JsonNode> connections, JsonNode pipelines) throws Exception {
        switch (type) {
            case "run_validation" -> {
                String pipelineId = command.path("pipelineId").asText();
                PipelineRunner r = manager.runner(pipelineId);
                if (r == null) return result(id, false, "pipeline " + pipelineId + " is not running on this agent", null);
                List<String> tables = new ArrayList<>();
                command.path("tables").forEach(t -> tables.add(t.asText()));
                List<Map<String, Object>> rows = r.validate(tables);
                boolean allMatch = rows.stream().allMatch(m -> Boolean.TRUE.equals(m.get("match")));
                ObjectNode data = mapper.createObjectNode();
                data.set("tables", mapper.valueToTree(rows));
                long mismatched = rows.stream().filter(m -> !Boolean.TRUE.equals(m.get("match"))).count();
                return result(id, true, allMatch ? "all " + rows.size() + " tables match" : mismatched + " of " + rows.size() + " tables differ", data);
            }
            case "test_connection", "list_tables", "check_prerequisites" -> {
                String connectionId = command.path("connectionId").asText();
                JsonNode conn = connections.get(connectionId);
                if (conn == null) return result(id, false, "connection " + connectionId + " was not sent to this agent", null);
                PipelineSpec.Endpoint ep = new PipelineSpec.Endpoint(connectionId, conn.path("type").asText(), conn.path("settings"), env);
                boolean source = ep.type().endsWith("_source");
                if (type.equals("test_connection")) {
                    if (!source) return result(id, true, Sinks.test(ep), null);
                    SourceDialect d = SourceDialect.forType(ep.type());
                    try (Connection c = d.connect(ep); Statement s = c.createStatement(); ResultSet rs = s.executeQuery("SELECT version()")) {
                        rs.next();
                        return result(id, true, "connected: " + rs.getString(1), null);
                    }
                }
                if (!source) return result(id, false, type + " applies to source connections only", null);
                SourceDialect d = SourceDialect.forType(ep.type());
                try (Connection c = d.connect(ep)) {
                    ObjectNode data = mapper.createObjectNode();
                    if (type.equals("list_tables")) {
                        List<Map<String, Object>> tables = d.listTables(c);
                        data.set("tables", mapper.valueToTree(tables));
                        return result(id, true, tables.size() + " tables", data);
                    }
                    List<String> tables = new ArrayList<>();
                    for (JsonNode p : pipelines) {
                        if (connectionId.equals(p.path("sourceConnectionId").asText())) {
                            p.path("tables").forEach(t -> {
                                if (!tables.contains(t.path("table").asText())) tables.add(t.path("table").asText());
                            });
                        }
                    }
                    command.path("tables").forEach(t -> {
                        if (!tables.contains(t.asText())) tables.add(t.asText());
                    });
                    List<Map<String, Object>> checks = d.checkPrerequisites(c, ep, tables);
                    long failedCount = checks.stream().filter(m -> !Boolean.TRUE.equals(m.get("ok"))).count();
                    data.set("checks", mapper.valueToTree(checks));
                    return result(id, failedCount == 0, failedCount == 0 ? "all checks passed" : failedCount + " check(s) failed", data);
                }
            }
            default -> {
                return result(id, false, "unsupported command " + type, null);
            }
        }
    }

    private ObjectNode result(String id, boolean ok, String message, ObjectNode data) {
        ObjectNode r = mapper.createObjectNode();
        r.put("commandId", id);
        r.put("ok", ok);
        if (message != null) r.put("message", message.length() > 4000 ? message.substring(0, 4000) : message);
        if (data != null) r.set("data", data);
        return r;
    }

    public List<ObjectNode> drainResults() {
        List<ObjectNode> out = new ArrayList<>();
        for (ObjectNode r; (r = results.poll()) != null; ) out.add(r);
        return out;
    }

    public void requeue(List<ObjectNode> list) {
        results.addAll(list);
    }

    public void shutdown() {
        pool.shutdownNow();
    }
}
