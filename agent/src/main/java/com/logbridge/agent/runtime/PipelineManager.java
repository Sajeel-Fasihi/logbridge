package com.logbridge.agent.runtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.batch.BatchSink;
import com.logbridge.agent.spec.PipelineSpec;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.Function;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Reconciles running pipelines with the desired state from the control plane: starts new ones, restarts on a config
 * change (configVersion) or after a failure (with backoff), stops paused/removed ones. Called from the sync thread only.
 */
public final class PipelineManager {
    private static final Logger log = LoggerFactory.getLogger(PipelineManager.class);
    private static final Duration MIN_BACKOFF = Duration.ofSeconds(15);
    private static final Duration MAX_BACKOFF = Duration.ofMinutes(5);

    private final Path dataDir;
    private final ObjectMapper mapper;
    private final Function<String, String> env;
    private final Function<PipelineSpec, BatchSink> sinkFactory;
    private final boolean keepBatches;
    private final Clock clock;
    private final ConcurrentLinkedQueue<ObjectNode> errors = new ConcurrentLinkedQueue<>();

    private final Map<String, Managed> pipelines = new LinkedHashMap<>();

    private static final class Managed {
        PipelineRunner runner;
        int configVersion;
        String desiredState;
        /** Status reported when there is no runner (paused, config error). */
        String status;
        Instant retryAt;
        Duration backoff = MIN_BACKOFF;
        String lastConfigError;
    }

    public PipelineManager(Path dataDir, ObjectMapper mapper, Function<String, String> env, Function<PipelineSpec, BatchSink> sinkFactory,
                           boolean keepBatches, Clock clock) {
        this.dataDir = dataDir;
        this.mapper = mapper;
        this.env = env;
        this.sinkFactory = sinkFactory;
        this.keepBatches = keepBatches;
        this.clock = clock;
    }

    public void reconcile(JsonNode pipelinesJson, Map<String, JsonNode> connections) {
        Set<String> seen = new HashSet<>();
        for (JsonNode p : pipelinesJson) {
            String id = p.path("id").asText();
            seen.add(id);
            Managed m = pipelines.computeIfAbsent(id, k -> new Managed());
            int version = p.path("configVersion").asInt();
            String desired = p.path("desiredState").asText();

            PipelineSpec spec;
            try {
                spec = PipelineSpec.fromControlPlane(p, connections, env);
            } catch (Exception e) {
                stopRunner(id, m);
                m.configVersion = version;
                m.status = "error";
                String msg = ErrorMasker.describe(e);
                if (!msg.equals(m.lastConfigError)) {
                    m.lastConfigError = msg;
                    errors.add(error(id, "unknown", "invalid pipeline config: " + msg));
                }
                continue;
            }
            m.lastConfigError = null;

            if (!"running".equals(desired)) {
                if (m.runner != null) log.info("pipeline {} desired state {}: stopping", id, desired);
                stopRunner(id, m);
                m.configVersion = version;
                m.desiredState = desired;
                m.status = "paused";
                continue;
            }

            boolean configChanged = m.runner != null && m.configVersion != version;
            if (configChanged) {
                log.info("pipeline {} config changed v{} -> v{}: restarting", id, m.configVersion, version);
                stopRunner(id, m);
                m.backoff = MIN_BACKOFF;
                m.retryAt = null;
            }
            if (m.runner != null && m.runner.failed()) {
                if (m.retryAt == null) {
                    m.retryAt = clock.instant().plus(m.backoff);
                    log.warn("pipeline {} failed; restarting in {}s", id, m.backoff.toSeconds());
                }
                if (clock.instant().isBefore(m.retryAt)) continue;
                stopRunner(id, m);
                m.backoff = m.backoff.multipliedBy(2).compareTo(MAX_BACKOFF) > 0 ? MAX_BACKOFF : m.backoff.multipliedBy(2);
                m.retryAt = null;
            }
            if (m.runner == null) {
                m.configVersion = version;
                m.desiredState = desired;
                m.status = null;
                start(m, spec);
            }
        }
        for (String id : new ArrayList<>(pipelines.keySet())) {
            if (!seen.contains(id)) {
                log.info("pipeline {} no longer assigned to this agent: stopping", id);
                stopRunner(id, pipelines.get(id));
                pipelines.remove(id);
            }
        }
    }

    /** Standalone mode: one pipeline from env, always running. */
    public void runStandalone(PipelineSpec spec) {
        Managed m = new Managed();
        m.configVersion = spec.configVersion();
        m.desiredState = "running";
        pipelines.put(spec.pipelineId(), m);
        start(m, spec);
    }

    private void start(Managed m, PipelineSpec spec) {
        BatchSink sink;
        try {
            sink = sinkFactory.apply(spec);
        } catch (Exception e) {
            m.status = "error";
            errors.add(error(spec.pipelineId(), ErrorMasker.kind(e), "destination config: " + ErrorMasker.describe(e)));
            return;
        }
        m.runner = new PipelineRunner(spec, dataDir, mapper, sink, keepBatches, errors::add, clock);
        m.runner.start();
    }

    private void stopRunner(String id, Managed m) {
        if (m.runner == null) return;
        m.runner.stop();
        m.runner = null;
        log.info("pipeline {} stopped", id);
    }

    public PipelineRunner runner(String pipelineId) {
        Managed m = pipelines.get(pipelineId);
        return m == null ? null : m.runner;
    }

    public List<ObjectNode> reports() {
        List<ObjectNode> out = new ArrayList<>();
        for (var e : pipelines.entrySet()) {
            Managed m = e.getValue();
            if (m.runner != null) {
                out.add(m.runner.report());
            } else if (m.status != null) {
                ObjectNode r = mapper.createObjectNode();
                r.put("pipelineId", e.getKey());
                r.put("configVersion", m.configVersion);
                r.put("status", m.status);
                r.putArray("tables");
                out.add(r);
            }
        }
        return out;
    }

    public List<ObjectNode> metrics() {
        List<ObjectNode> out = new ArrayList<>();
        for (Managed m : pipelines.values()) if (m.runner != null && !m.runner.failed()) out.add(m.runner.metric());
        return out;
    }

    public List<ObjectNode> drainErrors() {
        List<ObjectNode> out = new ArrayList<>();
        for (ObjectNode e; (e = errors.poll()) != null; ) out.add(e);
        return out;
    }

    /** Puts errors back after a failed sync so they are not lost. */
    public void requeueErrors(List<ObjectNode> list) {
        errors.addAll(list);
    }

    public void stopAll() {
        for (var e : pipelines.entrySet()) stopRunner(e.getKey(), e.getValue());
    }

    private ObjectNode error(String pipelineId, String kind, String message) {
        ObjectNode e = mapper.createObjectNode();
        e.put("pipelineId", pipelineId);
        e.put("id", "err_" + java.util.UUID.randomUUID().toString().replace("-", "").substring(0, 16));
        e.put("at", clock.instant().toString());
        e.put("kind", kind);
        e.put("message", message);
        return e;
    }
}
