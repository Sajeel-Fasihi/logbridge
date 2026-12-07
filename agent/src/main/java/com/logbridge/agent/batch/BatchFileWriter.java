package com.logbridge.agent.batch;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.logbridge.agent.event.ChangeEvent;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.List;
import java.util.zip.GZIPOutputStream;

/**
 * Writes gzip NDJSON batch files and JSON manifests. Every file is written to a temp name, fsynced, then atomically
 * renamed, so readers never see a partial file.
 */
public final class BatchFileWriter {
    private final ObjectMapper mapper;

    public BatchFileWriter(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    public void writeEvents(Path target, List<ChangeEvent> events) throws IOException {
        Files.createDirectories(target.getParent());
        Path tmp = target.resolveSibling(target.getFileName() + ".tmp");
        try (OutputStream os = Files.newOutputStream(tmp, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING);
             GZIPOutputStream gz = new GZIPOutputStream(os, 64 * 1024);
             BufferedWriter w = new BufferedWriter(new OutputStreamWriter(gz, StandardCharsets.UTF_8))) {
            for (ChangeEvent e : events) {
                ObjectNode line = mapper.createObjectNode();
                line.put("op", e.op());
                line.put("table", e.table());
                line.set("key", e.key());
                if (e.after() == null) line.putNull("after");
                else line.set("after", e.after());
                line.put("srcPos", e.srcPos());
                line.put("tsMs", e.tsMs());
                w.write(mapper.writeValueAsString(line));
                w.write('\n');
            }
        }
        fsyncAndMove(tmp, target);
    }

    public void writeManifest(Path target, BatchManifest manifest) throws IOException {
        Files.createDirectories(target.getParent());
        Path tmp = target.resolveSibling(target.getFileName() + ".tmp");
        Files.write(tmp, mapper.writerWithDefaultPrettyPrinter().writeValueAsBytes(manifest));
        fsyncAndMove(tmp, target);
    }

    private static void fsyncAndMove(Path tmp, Path target) throws IOException {
        try (FileChannel ch = FileChannel.open(tmp, StandardOpenOption.WRITE)) {
            ch.force(true);
        }
        Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
    }
}
