package com.logbridge.agent.runtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.Main;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Clock;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Managed mode: every sync interval, POST /v1/agent/sync with status, metrics, errors and command results; apply the
 * desired pipelines and run the returned commands. Only metadata crosses this line: no row data and no secrets (the
 * control plane knows env var names; values are read here). If the control plane is unreachable at startup, the
 * last successful response (cached on disk) keeps pipelines running.
 */
public final class AgentRuntime {
    private static final Logger log = LoggerFactory.getLogger(AgentRuntime.class);

    private final URI syncUri;
    private final String agentToken;
    private final Path dataDir;
    private final ObjectMapper mapper;
    private final PipelineManager manager;
    private final CommandExecutor commands;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private volatile boolean running = true;
    private int intervalSeconds = 15;

    public AgentRuntime(String apiUrl, String agentToken, Path dataDir, ObjectMapper mapper, Function<String, String> env, boolean keepBatches) {
        this.syncUri = URI.create(apiUrl.replaceAll("/+$", "") + "/v1/agent/sync");
        this.agentToken = agentToken;
        this.dataDir = dataDir;
        this.mapper = mapper;
        this.manager = new PipelineManager(dataDir, mapper, env,
                spec -> Sinks.create(spec.destination(), spec.writeOptions(), mapper, dataDir.resolve("batches").resolve(spec.pipelineId())),
                keepBatches, Clock.systemUTC());
        this.commands = new CommandExecutor(mapper, manager, env);
    }

    public void run() throws InterruptedException {
        log.info("managed mode: syncing with {}", syncUri);
        boolean everSynced = false;
        int failures = 0;
        while (running) {
            List<ObjectNode> errors = manager.drainErrors();
            List<ObjectNode> results = commands.drainResults();
            try {
                JsonNode resp = sync(errors, results);
                everSynced = true;
                failures = 0;
                cache(resp);
                apply(resp, true);
            } catch (Exception e) {
                manager.requeueErrors(errors);
                commands.requeue(results);
                failures++;
                log.warn("sync failed ({} in a row): {}", failures, ErrorMasker.describe(e));
                if (!everSynced) {
                    JsonNode cached = readCache();
                    if (cached != null) {
                        log.info("control plane unreachable; running pipelines from the last cached sync");
                        apply(cached, false);
                        everSynced = true; // only once
                    }
                }
            }
            sleep(Duration.ofSeconds(failures == 0 ? intervalSeconds : Math.min(60, intervalSeconds * Math.max(1, failures))));
        }
    }

    public void shutdown() {
        running = false;
        commands.shutdown();
        manager.stopAll();
    }

    private JsonNode sync(List<ObjectNode> errors, List<ObjectNode> results) throws IOException, InterruptedException {
        ObjectNode req = mapper.createObjectNode();
        req.put("agentVersion", Main.VERSION);
        req.put("sentAt", java.time.Instant.now().toString());
        ArrayNode pipes = req.putArray("pipelines");
        manager.reports().forEach(pipes::add);
        ArrayNode metrics = req.putArray("metrics");
        manager.metrics().forEach(metrics::add);
        ArrayNode errs = req.putArray("errors");
        errors.forEach(errs::add);
        ArrayNode res = req.putArray("commandResults");
        results.forEach(res::add);

        HttpRequest request = HttpRequest.newBuilder(syncUri)
                .timeout(Duration.ofSeconds(30))
                .header("authorization", "Bearer " + agentToken)
                .header("content-type", "application/json")
                .header("user-agent", "logbridge-agent/" + Main.VERSION)
                .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(req)))
                .build();
        HttpResponse<String> resp = http.send(request, HttpResponse.BodyHandlers.ofString());
        if (resp.statusCode() != 200) {
            String body = resp.body() == null ? "" : resp.body();
            throw new IOException("sync returned HTTP " + resp.statusCode() + ": " + (body.length() > 300 ? body.substring(0, 300) : body));
        }
        return mapper.readTree(resp.body());
    }

    private void apply(JsonNode resp, boolean runCommands) {
        intervalSeconds = Math.max(1, resp.path("syncIntervalSeconds").asInt(15));
        Map<String, JsonNode> connections = new HashMap<>();
        resp.path("connections").forEach(c -> connections.put(c.path("id").asText(), c));
        manager.reconcile(resp.path("pipelines"), connections);
        if (runCommands) {
            for (JsonNode c : resp.path("commands")) {
                log.info("command {} {}", c.path("id").asText(), c.path("type").asText());
                commands.submit(c, connections, resp.path("pipelines"));
            }
        }
    }

    /** Cached without commands (they must run once) — the response contains no secrets. */
    private void cache(JsonNode resp) {
        try {
            Path f = dataDir.resolve("control").resolve("last-sync.json");
            Files.createDirectories(f.getParent());
            ObjectNode copy = resp.deepCopy();
            copy.putArray("commands");
            Path tmp = f.resolveSibling("last-sync.json.tmp");
            Files.writeString(tmp, mapper.writeValueAsString(copy));
            Files.move(tmp, f, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            log.warn("could not cache sync response", e);
        }
    }

    private JsonNode readCache() {
        try {
            Path f = dataDir.resolve("control").resolve("last-sync.json");
            return Files.exists(f) ? mapper.readTree(f.toFile()) : null;
        } catch (IOException e) {
            return null;
        }
    }

    private void sleep(Duration d) throws InterruptedException {
        long until = System.currentTimeMillis() + d.toMillis();
        while (running && System.currentTimeMillis() < until) Thread.sleep(Math.min(500, until - System.currentTimeMillis() + 1));
    }
}
