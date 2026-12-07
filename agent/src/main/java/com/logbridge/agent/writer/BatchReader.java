package com.logbridge.agent.writer;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.event.ChangeEvent;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

/** Reads batch files and reduces them to the newest change per primary key. */
public final class BatchReader {
    private final ObjectMapper mapper;

    public BatchReader(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    public List<ChangeEvent> read(Path file) throws IOException {
        List<ChangeEvent> out = new ArrayList<>();
        try (var r = new BufferedReader(new InputStreamReader(new GZIPInputStream(Files.newInputStream(file)), StandardCharsets.UTF_8))) {
            for (String line; (line = r.readLine()) != null; ) {
                if (line.isBlank()) continue;
                JsonNode n = mapper.readTree(line);
                JsonNode after = n.get("after");
                out.add(new ChangeEvent(
                        n.get("op").asText(),
                        n.get("table").asText(),
                        (ObjectNode) n.get("key"),
                        after == null || after.isNull() ? null : (ObjectNode) after,
                        n.get("srcPos").asText(),
                        n.get("tsMs").asLong()));
            }
        }
        return out;
    }

    /**
     * Keeps only the newest change per key (CLAUDE.md section 8.3). Order of first appearance is preserved so output
     * is deterministic. On equal srcPos the later event in the file wins.
     */
    public static List<ChangeEvent> newestPerKey(List<ChangeEvent> events) {
        Map<String, ChangeEvent> byKey = new LinkedHashMap<>();
        for (ChangeEvent e : events) {
            byKey.merge(e.key().toString(), e, (old, neu) -> neu.srcPos().compareTo(old.srcPos()) >= 0 ? neu : old);
        }
        return new ArrayList<>(byKey.values());
    }
}
