package com.logbridge.agent.writer;

import static com.logbridge.agent.testutil.Snapshot.assertMatches;

import com.logbridge.agent.writer.WriteOptions.DeleteMode;
import com.logbridge.agent.writer.postgres.PostgresSql;
import com.logbridge.agent.writer.snowflake.SnowflakeConfig.IdentifierCase;
import com.logbridge.agent.writer.snowflake.SnowflakeConfig.TimestampType;
import com.logbridge.agent.writer.snowflake.SnowflakeSql;
import org.junit.jupiter.api.Test;

/** Snapshot tests for generated DDL and apply SQL. Review src/test/resources/snapshots/* when they change. */
class SqlGenerationTest {
    private final TargetTable orders = TargetTable.from(Fixtures.orders());
    private final WriteOptions hard = WriteOptions.defaults();
    private final WriteOptions soft = new WriteOptions(DeleteMode.SOFT, true, true);

    @Test
    void postgres() {
        assertMatches("postgres/create_table_hard.sql", PostgresSql.createTable("public", orders, hard));
        assertMatches("postgres/create_table_soft.sql", PostgresSql.createTable("public", orders, soft));
        assertMatches("postgres/create_changes.sql", PostgresSql.createChangesTable("public", orders));
        assertMatches("postgres/create_stage.sql", PostgresSql.createStage(orders));
        assertMatches("postgres/copy_stage.sql", PostgresSql.copyStage(orders));
        assertMatches("postgres/upsert_hard.sql", PostgresSql.upsert("public", orders, hard));
        assertMatches("postgres/delete_hard.sql", PostgresSql.delete("public", orders, hard));
        assertMatches("postgres/upsert_soft.sql", PostgresSql.upsert("public", orders, soft));
        assertMatches("postgres/delete_soft.sql", PostgresSql.delete("public", orders, soft));
        assertMatches("postgres/insert_changes.sql", PostgresSql.insertChanges("public", orders));
        assertMatches("postgres/add_column.sql", PostgresSql.addColumn("public", "orders", orders.columns().get(4)));
    }

    @Test
    void snowflakePreserveCaseNtz() {
        SnowflakeSql sf = new SnowflakeSql(IdentifierCase.PRESERVE, TimestampType.TIMESTAMP_NTZ);
        String fq = sf.table("RAW", "SHOP", orders.name());
        String loc = sf.stageLocation(fq, null, "logbridge/flush-1/orders/");
        assertMatches("snowflake/create_table_hard.sql", sf.createTable(fq, orders, hard));
        assertMatches("snowflake/create_stage_table.sql", sf.createStageTable(orders));
        assertMatches("snowflake/put.sql", sf.put("/data/batches/pipe_x/snowflake/flush-1-orders.json.gz", loc));
        assertMatches("snowflake/copy_into.sql", sf.copyInto(orders, loc));
        assertMatches("snowflake/merge_hard.sql", sf.merge(fq, orders, hard));
    }

    @Test
    void snowflakeUpperCaseTzSoftDeleteWithHistory() {
        SnowflakeSql sf = new SnowflakeSql(IdentifierCase.UPPER, TimestampType.TIMESTAMP_TZ);
        String fq = sf.table("RAW", "SHOP", orders.name());
        assertMatches("snowflake/upper_create_table_soft.sql", sf.createTable(fq, orders, soft));
        assertMatches("snowflake/upper_create_changes.sql", sf.createChangesTable(sf.table("RAW", "SHOP", "orders__changes"), orders));
        assertMatches("snowflake/upper_merge_soft.sql", sf.merge(fq, orders, soft));
        assertMatches("snowflake/upper_named_stage_location.sql", sf.stageLocation(fq, "RAW.SHOP.LOGBRIDGE_STAGE", "logbridge/f1/ORDERS/"));
    }
}
