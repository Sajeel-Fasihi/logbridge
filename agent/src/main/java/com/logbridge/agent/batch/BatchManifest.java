package com.logbridge.agent.batch;

import com.logbridge.agent.event.TableSchema;
import java.util.List;

/**
 * One flush = one manifest. It lists every per-table batch file written in that flush. A manifest is written only
 * after all of its files are durably on disk, so a manifest's presence means the flush is complete.
 */
public record BatchManifest(String flushId, String pipelineId, long createdAtMs, List<TableFile> files) {

    public record TableFile(String table, String path, int events, String minSrcPos, String maxSrcPos, TableSchema schema) {}

    public int totalEvents() {
        return files.stream().mapToInt(TableFile::events).sum();
    }
}
