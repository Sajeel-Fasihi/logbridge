package com.logbridge.agent.writer.postgres;

import com.logbridge.agent.writer.ColumnType;
import com.logbridge.agent.writer.TargetTable;
import com.logbridge.agent.writer.TargetTable.Col;
import com.logbridge.agent.writer.WriteOptions;
import com.logbridge.agent.writer.WriteOptions.DeleteMode;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;

/**
 * SQL generation for the PostgreSQL destination. Pure functions; covered by snapshot tests.
 *
 * <p>Apply path per table: COPY deduped changes into a temp stage table, then
 * <ol>
 *   <li>(change history) INSERT every staged change into {@code <table>__changes}</li>
 *   <li>upsert non-deletes: {@code INSERT ... ON CONFLICT (pk) DO UPDATE ... WHERE excluded._lb_src_pos > t._lb_src_pos}</li>
 *   <li>deletes: hard {@code DELETE ... WHERE t._lb_src_pos < s._lb_src_pos}, or soft upsert of {@code _lb_deleted = true}</li>
 * </ol>
 * All tables of one flush run in one transaction; source offsets are committed only after it commits.
 */
public final class PostgresSql {
    private PostgresSql() {}

    public static String q(String ident) {
        return "\"" + ident.replace("\"", "\"\"") + "\"";
    }

    public static String qualified(String schema, String table) {
        return q(schema) + "." + q(table);
    }

    public static String sqlType(ColumnType t) {
        return switch (t.kind()) {
            case BOOLEAN -> "boolean";
            case INT16 -> "smallint";
            case INT32 -> "integer";
            case INT64 -> "bigint";
            case FLOAT32 -> "real";
            case FLOAT64 -> "double precision";
            case DECIMAL -> t.precision() == null ? "numeric" : "numeric(" + t.precision() + "," + t.scale() + ")";
            case STRING -> "text";
            case BINARY -> "bytea";
            case DATE -> "date";
            case TIME -> "time(6)";
            case TIMETZ -> "timetz(6)";
            case TIMESTAMP -> "timestamp(6)";
            case TIMESTAMPTZ -> "timestamptz(6)";
            case JSON -> "jsonb";
            case UUID -> "uuid";
            case INTERVAL -> "interval";
        };
    }

    /** Non-key columns are nullable so soft deletes of never-seen rows and partial column sets always load. */
    public static String createTable(String schema, TargetTable t, WriteOptions o) {
        List<String> defs = new ArrayList<>();
        for (Col c : t.columns()) {
            defs.add(q(c.name()) + " " + sqlType(c.type()) + (t.primaryKey().contains(c.name()) ? " NOT NULL" : ""));
        }
        defs.add(q(TargetTable.SRC_POS) + " varchar(40) COLLATE \"C\" NOT NULL");
        defs.add(q(TargetTable.SYNCED_AT) + " timestamptz NOT NULL DEFAULT now()");
        if (o.deleteMode() == DeleteMode.SOFT) defs.add(q(TargetTable.DELETED) + " boolean NOT NULL DEFAULT false");
        defs.add("PRIMARY KEY (" + cols(t.primaryKey()) + ")");
        return "CREATE TABLE IF NOT EXISTS " + qualified(schema, t.name()) + " (\n  " + String.join(",\n  ", defs) + "\n)";
    }

    public static String createChangesTable(String schema, TargetTable t) {
        List<String> defs = new ArrayList<>();
        for (Col c : t.columns()) defs.add(q(c.name()) + " " + sqlType(c.type()));
        defs.add(q(TargetTable.OP) + " char(1) NOT NULL");
        defs.add(q(TargetTable.SRC_POS) + " varchar(40) COLLATE \"C\" NOT NULL");
        defs.add(q(TargetTable.SYNCED_AT) + " timestamptz NOT NULL DEFAULT now()");
        return "CREATE TABLE IF NOT EXISTS " + qualified(schema, t.name() + "__changes") + " (\n  " + String.join(",\n  ", defs) + "\n)";
    }

    public static String addColumn(String schema, String table, Col c) {
        return "ALTER TABLE " + qualified(schema, table) + " ADD COLUMN IF NOT EXISTS " + q(c.name()) + " " + sqlType(c.type());
    }

    public static String stageName(TargetTable t) {
        return q("_lb_stage_" + t.name());
    }

    public static String createStage(TargetTable t) {
        List<String> defs = new ArrayList<>();
        for (Col c : t.columns()) defs.add(q(c.name()) + " " + sqlType(c.type()));
        defs.add(q(TargetTable.OP) + " char(1) NOT NULL");
        defs.add(q(TargetTable.SRC_POS) + " varchar(40) COLLATE \"C\" NOT NULL");
        return "CREATE TEMP TABLE " + stageName(t) + " (\n  " + String.join(",\n  ", defs) + "\n) ON COMMIT DROP";
    }

    /** Column order of the COPY stream: table columns, then _lb_op, then _lb_src_pos. */
    public static String copyStage(TargetTable t) {
        return "COPY " + stageName(t) + " (" + cols(names(t.columns())) + ", " + q(TargetTable.OP) + ", " + q(TargetTable.SRC_POS)
                + ") FROM STDIN (FORMAT text)";
    }

    public static String insertChanges(String schema, TargetTable t) {
        String c = cols(names(t.columns())) + ", " + q(TargetTable.OP) + ", " + q(TargetTable.SRC_POS);
        return "INSERT INTO " + qualified(schema, t.name() + "__changes") + " (" + c + ")\nSELECT " + c + " FROM " + stageName(t);
    }

    /** Newest staged row per key; a no-op when the agent already deduped, required when change history staged everything. */
    private static String latestPerKey(TargetTable t, String where) {
        return "SELECT DISTINCT ON (" + cols(t.primaryKey()) + ") * FROM " + stageName(t) + " WHERE " + where
                + " ORDER BY " + cols(t.primaryKey()) + ", " + q(TargetTable.SRC_POS) + " DESC";
    }

    public static String upsert(String schema, TargetTable t, WriteOptions o) {
        List<String> insertCols = new ArrayList<>(names(t.columns()));
        insertCols.add(TargetTable.SRC_POS);
        List<String> sets = new ArrayList<>();
        for (Col c : t.nonKeyColumns()) sets.add(q(c.name()) + " = EXCLUDED." + q(c.name()));
        sets.add(q(TargetTable.SRC_POS) + " = EXCLUDED." + q(TargetTable.SRC_POS));
        sets.add(q(TargetTable.SYNCED_AT) + " = now()");
        if (o.deleteMode() == DeleteMode.SOFT) {
            insertCols.add(TargetTable.DELETED);
            sets.add(q(TargetTable.DELETED) + " = false");
        }
        String select = names(t.columns()).stream().map(PostgresSql::q).collect(Collectors.joining(", "))
                + ", " + q(TargetTable.SRC_POS) + (o.deleteMode() == DeleteMode.SOFT ? ", false" : "");
        // Hidden columns set after the latest-per-key subquery; that subquery orders by the key, so the ON CONFLICT
        // target is touched at most once per statement.
        return "INSERT INTO " + qualified(schema, t.name()) + " AS t (" + cols(insertCols) + ")\n"
                + "SELECT " + select + " FROM (" + latestPerKey(t, q(TargetTable.OP) + " <> 'd'") + ") s\n"
                + "ON CONFLICT (" + cols(t.primaryKey()) + ") DO UPDATE SET\n  " + String.join(",\n  ", sets) + "\n"
                + "WHERE EXCLUDED." + q(TargetTable.SRC_POS) + " > t." + q(TargetTable.SRC_POS);
    }

    public static String delete(String schema, TargetTable t, WriteOptions o) {
        String join = t.primaryKey().stream().map(k -> "t." + q(k) + " = s." + q(k)).collect(Collectors.joining(" AND "));
        String deletes = "(" + latestPerKey(t, q(TargetTable.OP) + " = 'd'") + ")";
        if (o.deleteMode() == DeleteMode.HARD) {
            return "DELETE FROM " + qualified(schema, t.name()) + " t\nUSING " + deletes + " s\n"
                    + "WHERE " + join + " AND t." + q(TargetTable.SRC_POS) + " < s." + q(TargetTable.SRC_POS);
        }
        List<String> keyCols = t.primaryKey();
        return "INSERT INTO " + qualified(schema, t.name()) + " AS t (" + cols(keyCols) + ", " + q(TargetTable.SRC_POS) + ", " + q(TargetTable.DELETED) + ")\n"
                + "SELECT " + cols(keyCols) + ", " + q(TargetTable.SRC_POS) + ", true FROM " + deletes + " s\n"
                + "ON CONFLICT (" + cols(keyCols) + ") DO UPDATE SET\n  "
                + q(TargetTable.DELETED) + " = true,\n  "
                + q(TargetTable.SRC_POS) + " = EXCLUDED." + q(TargetTable.SRC_POS) + ",\n  "
                + q(TargetTable.SYNCED_AT) + " = now()\n"
                + "WHERE EXCLUDED." + q(TargetTable.SRC_POS) + " > t." + q(TargetTable.SRC_POS);
    }

    private static List<String> names(List<Col> cs) {
        return cs.stream().map(Col::name).toList();
    }

    private static String cols(List<String> names) {
        return names.stream().map(PostgresSql::q).collect(Collectors.joining(", "));
    }
}
