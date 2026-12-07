package com.logbridge.agent.writer;

import com.logbridge.agent.event.TableSchema;
import java.util.ArrayList;
import java.util.List;

/**
 * A destination table derived from a source table schema: column names, resolved types and primary key.
 * Hidden columns ({@code _lb_src_pos}, {@code _lb_synced_at}, {@code _lb_deleted}) are added by each dialect.
 */
public record TargetTable(String sourceTable, String name, List<Col> columns, List<String> primaryKey) {

    public record Col(String name, ColumnType type, TableSchema.Column source) {}

    public static final String SRC_POS = "_lb_src_pos";
    public static final String SYNCED_AT = "_lb_synced_at";
    public static final String DELETED = "_lb_deleted";
    public static final String OP = "_lb_op";

    public static TargetTable from(TableSchema schema) {
        List<Col> cols = new ArrayList<>();
        for (TableSchema.Column c : schema.columns()) cols.add(new Col(c.name(), TypeResolver.resolve(c), c));
        String name = schema.table().substring(schema.table().indexOf('.') + 1);
        return new TargetTable(schema.table(), name, cols, schema.primaryKey());
    }

    public List<Col> nonKeyColumns() {
        return columns.stream().filter(c -> !primaryKey.contains(c.name())).toList();
    }
}
