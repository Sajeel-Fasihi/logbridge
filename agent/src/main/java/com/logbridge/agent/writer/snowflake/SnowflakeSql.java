package com.logbridge.agent.writer.snowflake;

import com.logbridge.agent.writer.ColumnType;
import com.logbridge.agent.writer.TargetTable;
import com.logbridge.agent.writer.TargetTable.Col;
import com.logbridge.agent.writer.WriteOptions;
import com.logbridge.agent.writer.WriteOptions.DeleteMode;
import com.logbridge.agent.writer.snowflake.SnowflakeConfig.IdentifierCase;
import com.logbridge.agent.writer.snowflake.SnowflakeConfig.TimestampType;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.stream.Collectors;

/**
 * SQL generation for the Snowflake destination. Pure functions; covered by snapshot tests.
 *
 * <p>Write path per table: PUT the staged NDJSON.gz file to the table stage (or a named stage), COPY INTO a temporary
 * stage table with MATCH_BY_COLUMN_NAME, optionally append everything to {@code <table>__changes}, then one MERGE
 * that applies only changes whose {@code _lb_src_pos} is newer than the stored row's.
 */
public final class SnowflakeSql {
    /** Unbounded source NUMERIC has no exact Snowflake equivalent; this keeps 28 integer digits and 10 decimals. */
    public static final String UNBOUNDED_DECIMAL = "NUMBER(38,10)";

    private final IdentifierCase identifierCase;
    private final TimestampType timestampType;

    public SnowflakeSql(IdentifierCase identifierCase, TimestampType timestampType) {
        this.identifierCase = identifierCase;
        this.timestampType = timestampType;
    }

    public String q(String ident) {
        String s = identifierCase == IdentifierCase.UPPER ? ident.toUpperCase(Locale.ROOT) : ident;
        return "\"" + s.replace("\"", "\"\"") + "\"";
    }

    /** Name of a column as it appears in the table (what MATCH_BY_COLUMN_NAME and staged JSON keys must use). */
    public String physical(String ident) {
        return identifierCase == IdentifierCase.UPPER ? ident.toUpperCase(Locale.ROOT) : ident;
    }

    public String sqlType(ColumnType t) {
        return switch (t.kind()) {
            case BOOLEAN -> "BOOLEAN";
            case INT16 -> "NUMBER(5,0)";
            case INT32 -> "NUMBER(10,0)";
            case INT64 -> "NUMBER(19,0)";
            case FLOAT32, FLOAT64 -> "FLOAT";
            case DECIMAL -> t.precision() == null || t.precision() > 38
                    ? UNBOUNDED_DECIMAL
                    : "NUMBER(" + t.precision() + "," + Math.min(t.scale(), t.precision()) + ")";
            case STRING, TIMETZ, INTERVAL -> "VARCHAR";
            case UUID -> "VARCHAR(36)";
            case BINARY -> "BINARY";
            case DATE -> "DATE";
            case TIME -> "TIME(9)";
            case TIMESTAMP -> "TIMESTAMP_NTZ(9)";
            case TIMESTAMPTZ -> timestampType == TimestampType.TIMESTAMP_TZ ? "TIMESTAMP_TZ(9)" : "TIMESTAMP_NTZ(9)";
            case JSON -> "VARIANT";
        };
    }

    public String table(String database, String schema, String name) {
        return q(database) + "." + q(schema) + "." + q(name);
    }

    public String createTable(String fqTable, TargetTable t, WriteOptions o) {
        List<String> defs = new ArrayList<>();
        for (Col c : t.columns()) {
            defs.add(q(c.name()) + " " + sqlType(c.type()) + (t.primaryKey().contains(c.name()) ? " NOT NULL" : ""));
        }
        defs.add(q(TargetTable.SRC_POS) + " VARCHAR(40) NOT NULL");
        defs.add(q(TargetTable.SYNCED_AT) + " TIMESTAMP_NTZ(9) NOT NULL DEFAULT SYSDATE()");
        if (o.deleteMode() == DeleteMode.SOFT) defs.add(q(TargetTable.DELETED) + " BOOLEAN NOT NULL DEFAULT FALSE");
        defs.add("PRIMARY KEY (" + cols(t.primaryKey()) + ")");
        return "CREATE TABLE IF NOT EXISTS " + fqTable + " (\n  " + String.join(",\n  ", defs) + "\n)";
    }

    public String createChangesTable(String fqChanges, TargetTable t) {
        List<String> defs = new ArrayList<>();
        for (Col c : t.columns()) defs.add(q(c.name()) + " " + sqlType(c.type()));
        defs.add(q(TargetTable.OP) + " VARCHAR(1) NOT NULL");
        defs.add(q(TargetTable.SRC_POS) + " VARCHAR(40) NOT NULL");
        defs.add(q(TargetTable.SYNCED_AT) + " TIMESTAMP_NTZ(9) NOT NULL DEFAULT SYSDATE()");
        return "CREATE TABLE IF NOT EXISTS " + fqChanges + " (\n  " + String.join(",\n  ", defs) + "\n)";
    }

    public String addColumn(String fqTable, Col c) {
        return "ALTER TABLE " + fqTable + " ADD COLUMN IF NOT EXISTS " + q(c.name()) + " " + sqlType(c.type());
    }

    public String stageTableName(TargetTable t) {
        return q("_LB_STAGE_" + t.name());
    }

    public String createStageTable(TargetTable t) {
        List<String> defs = new ArrayList<>();
        for (Col c : t.columns()) defs.add(q(c.name()) + " " + sqlType(c.type()));
        defs.add(q(TargetTable.OP) + " VARCHAR(1) NOT NULL");
        defs.add(q(TargetTable.SRC_POS) + " VARCHAR(40) NOT NULL");
        return "CREATE OR REPLACE TEMPORARY TABLE " + stageTableName(t) + " (\n  " + String.join(",\n  ", defs) + "\n)";
    }

    /** Stage location: the destination table's own stage by default, or a named internal stage. */
    public String stageLocation(String fqTable, String namedStage, String subPath) {
        String base = namedStage == null ? "@" + tableStageRef(fqTable) : "@" + namedStage;
        return base + "/" + subPath;
    }

    /**
     * Table stage reference: @db.schema."%table". The % goes inside the quotes of the table part.
     * TODO(live test): confirm this quoting against a real account once Snowflake credentials exist.
     */
    private static String tableStageRef(String fqTable) {
        int lastDot = fqTable.lastIndexOf(".\"");
        return fqTable.substring(0, lastDot + 1) + "\"%" + fqTable.substring(lastDot + 2);
    }

    public String put(String localFile, String stageLocation) {
        String path = localFile.replace('\\', '/').replace("'", "\\'");
        return "PUT 'file://" + path + "' '" + stageLocation + "' AUTO_COMPRESS = FALSE SOURCE_COMPRESSION = GZIP OVERWRITE = TRUE";
    }

    public String copyInto(TargetTable t, String stageLocation) {
        return "COPY INTO " + stageTableName(t) + "\nFROM '" + stageLocation + "'\n"
                + "FILE_FORMAT = (TYPE = JSON COMPRESSION = GZIP)\n"
                + "MATCH_BY_COLUMN_NAME = CASE_SENSITIVE\n"
                + "PURGE = TRUE\n"
                + "ON_ERROR = ABORT_STATEMENT";
    }

    public String insertChanges(String fqChanges, TargetTable t) {
        String c = allStageCols(t);
        return "INSERT INTO " + fqChanges + " (" + c + ")\nSELECT " + c + " FROM " + stageTableName(t);
    }

    public String merge(String fqTable, TargetTable t, WriteOptions o) {
        String on = t.primaryKey().stream().map(k -> "t." + q(k) + " = s." + q(k)).collect(Collectors.joining(" AND "));
        String newer = "s." + q(TargetTable.SRC_POS) + " > t." + q(TargetTable.SRC_POS);
        String op = "s." + q(TargetTable.OP);

        List<String> sets = new ArrayList<>();
        for (Col c : t.nonKeyColumns()) sets.add(q(c.name()) + " = s." + q(c.name()));
        sets.add(q(TargetTable.SRC_POS) + " = s." + q(TargetTable.SRC_POS));
        sets.add(q(TargetTable.SYNCED_AT) + " = SYSDATE()");
        if (o.deleteMode() == DeleteMode.SOFT) sets.add(q(TargetTable.DELETED) + " = FALSE");

        List<String> insCols = new ArrayList<>();
        List<String> insVals = new ArrayList<>();
        for (Col c : t.columns()) {
            insCols.add(q(c.name()));
            insVals.add("s." + q(c.name()));
        }
        insCols.add(q(TargetTable.SRC_POS));
        insVals.add("s." + q(TargetTable.SRC_POS));

        StringBuilder sb = new StringBuilder();
        sb.append("MERGE INTO ").append(fqTable).append(" t\nUSING (\n  SELECT * FROM ").append(stageTableName(t)).append("\n")
          .append("  QUALIFY ROW_NUMBER() OVER (PARTITION BY ").append(cols(t.primaryKey()))
          .append(" ORDER BY ").append(q(TargetTable.SRC_POS)).append(" DESC) = 1\n) s\nON ").append(on).append("\n");
        if (o.deleteMode() == DeleteMode.HARD) {
            sb.append("WHEN MATCHED AND ").append(op).append(" = 'd' AND ").append(newer).append(" THEN DELETE\n");
        } else {
            sb.append("WHEN MATCHED AND ").append(op).append(" = 'd' AND ").append(newer).append(" THEN UPDATE SET\n  ")
              .append(q(TargetTable.DELETED)).append(" = TRUE,\n  ")
              .append(q(TargetTable.SRC_POS)).append(" = s.").append(q(TargetTable.SRC_POS)).append(",\n  ")
              .append(q(TargetTable.SYNCED_AT)).append(" = SYSDATE()\n");
        }
        sb.append("WHEN MATCHED AND ").append(op).append(" <> 'd' AND ").append(newer).append(" THEN UPDATE SET\n  ")
          .append(String.join(",\n  ", sets)).append("\n");
        sb.append("WHEN NOT MATCHED AND ").append(op).append(" <> 'd' THEN INSERT (").append(String.join(", ", insCols))
          .append(")\n  VALUES (").append(String.join(", ", insVals)).append(")");
        if (o.deleteMode() == DeleteMode.SOFT) {
            List<String> keyCols = new ArrayList<>(t.primaryKey().stream().map(this::q).toList());
            List<String> keyVals = new ArrayList<>(t.primaryKey().stream().map(k -> "s." + q(k)).toList());
            keyCols.add(q(TargetTable.SRC_POS));
            keyVals.add("s." + q(TargetTable.SRC_POS));
            keyCols.add(q(TargetTable.DELETED));
            keyVals.add("TRUE");
            sb.append("\nWHEN NOT MATCHED AND ").append(op).append(" = 'd' THEN INSERT (").append(String.join(", ", keyCols))
              .append(")\n  VALUES (").append(String.join(", ", keyVals)).append(")");
        }
        return sb.toString();
    }

    public String connectionCheck() {
        return "SELECT CURRENT_ACCOUNT(), CURRENT_USER(), CURRENT_ROLE(), CURRENT_WAREHOUSE(), CURRENT_DATABASE(), CURRENT_SCHEMA(), CURRENT_VERSION()";
    }

    private String allStageCols(TargetTable t) {
        List<String> c = new ArrayList<>(t.columns().stream().map(col -> q(col.name())).toList());
        c.add(q(TargetTable.OP));
        c.add(q(TargetTable.SRC_POS));
        return String.join(", ", c);
    }

    private String cols(List<String> names) {
        return names.stream().map(this::q).collect(Collectors.joining(", "));
    }
}
