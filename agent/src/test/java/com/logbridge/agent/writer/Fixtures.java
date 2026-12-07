package com.logbridge.agent.writer;

import com.logbridge.agent.event.TableSchema;
import com.logbridge.agent.event.TableSchema.Column;
import java.util.List;
import java.util.Map;

/** Schema of the seed `public.orders` table as Debezium describes it (with column.propagate.source.type). */
public final class Fixtures {
    private Fixtures() {}

    static Map<String, String> src(String type, String length, String scale) {
        return scale == null
                ? Map.of(TypeResolver.SRC_TYPE, type, TypeResolver.SRC_LENGTH, length)
                : Map.of(TypeResolver.SRC_TYPE, type, TypeResolver.SRC_LENGTH, length, TypeResolver.SRC_SCALE, scale);
    }

    public static TableSchema orders() {
        return new TableSchema("public.orders", List.of(
                new Column("id", "int64", null, false, src("BIGSERIAL", "19", "0")),
                new Column("customer_id", "int64", null, false, src("INT8", "19", "0")),
                new Column("quantity", "int32", null, false, src("INT4", "10", "0")),
                new Column("amount", "string", null, false, src("NUMERIC", "12", "2")),
                new Column("status", "string", null, false, src("TEXT", "2147483647", null)),
                new Column("ordered_on", "int32", "io.debezium.time.Date", false, src("DATE", "13", "0")),
                new Column("created_at", "string", "io.debezium.time.ZonedTimestamp", false, src("TIMESTAMPTZ", "35", "6")),
                new Column("attributes", "string", "io.debezium.data.Json", true, src("JSONB", "2147483647", null))),
                List.of("id"));
    }
}
