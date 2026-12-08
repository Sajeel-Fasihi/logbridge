package com.logbridge.agent.source;

import com.fasterxml.jackson.databind.JsonNode;
import com.logbridge.agent.spec.PipelineSpec;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.Properties;

/** Everything source-specific: Debezium config, log position encoding, and metadata queries over JDBC. */
public interface SourceDialect {

    /** Debezium embedded-engine properties for this pipeline. */
    Properties debeziumProperties(PipelineSpec spec, Path dataDir) throws SQLException;

    /**
     * Fixed-width, string-comparable source position for a change record's {@code source} block. Returns
     * {@link com.logbridge.agent.event.SrcPos#SNAPSHOT} for snapshot reads; the normalizer then substitutes the
     * position of the last streamed change (see EventNormalizer).
     */
    String srcPos(JsonNode source);

    /** schema.table from a record's source block. */
    String tableName(JsonNode source);

    Connection connect(PipelineSpec.Endpoint source) throws SQLException;

    /** Tables visible to the replication user: names, row estimates, PK presence, columns. Never row data. */
    List<Map<String, Object>> listTables(Connection c) throws SQLException;

    /** Prerequisite checks with a fix hint per failed check. */
    List<Map<String, Object>> checkPrerequisites(Connection c, PipelineSpec.Endpoint source, List<String> tables) throws SQLException;

    long countRows(Connection c, String table) throws SQLException;

    /**
     * Makes the source write something to its change log, so a connector that is idle (or still locating its
     * restart position after a restart) reaches a point where it can pause streaming for a blocking snapshot.
     * Best effort; the default does nothing.
     */
    default void nudge(PipelineSpec.Endpoint source) throws SQLException {}

    static SourceDialect forType(String connectionType) {
        return switch (connectionType) {
            case "postgres_source" -> new PostgresDialect();
            case "mysql_source" -> new MySqlDialect();
            default -> throw new IllegalArgumentException("unsupported source type " + connectionType);
        };
    }

    static Map<String, Object> check(String name, boolean ok, String detail, String fixSql) {
        java.util.LinkedHashMap<String, Object> m = new java.util.LinkedHashMap<>();
        m.put("name", name);
        m.put("ok", ok);
        m.put("detail", detail);
        if (!ok && fixSql != null) m.put("fixSql", fixSql);
        return m;
    }
}
