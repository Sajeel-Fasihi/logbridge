/** Static docs served as MCP resources (logbridge://docs/*). Kept short: assistants read them on demand. */

export const QUICKSTART = `# Logbridge quickstart

1. **Register an agent** (UI: Agents > New agent). Run the docker one-liner on a host that can reach your databases.
   The agent only makes outbound HTTPS calls to Logbridge; row data never leaves your network except into your destination.
2. **Put secrets in the agent's environment** (e.g. \`-e PG_SOURCE_PASSWORD=...\`). Connections in Logbridge store only the
   *name* of the env var, never the value.
3. **Create connections** in the UI (a source: Postgres 13+ or MySQL 8; a destination: Snowflake or Postgres).
   MCP cannot create connections, by design.
4. **Prepare the source**: Source prerequisites shows the SQL to run (replication user, publication or binlog settings).
5. **Create a pipeline** (UI wizard, REST, or the create_pipeline MCP tool): pick tables, then start it.
6. **Watch it**: get_pipeline_status shows snapshot progress per table, then lag once streaming.
7. **Validate**: run_validation compares row counts; get_validation_report shows the result.
`;

export const RUNBOOKS = `# Logbridge runbooks

## Agent offline
- On the agent host: \`docker ps\`, \`docker logs logbridge-agent --tail 200\`.
- It needs outbound HTTPS to the API. Restarting is safe: it resumes from the last committed log position.

## Lag growing
- Destination slow: check warehouse size / locks on the destination.
- Large transactions or bulk loads on the source: lag recovers once they are applied.
- Tune per pipeline: batchIntervalSeconds (latency) and maxEventsPerBatch (throughput).

## Permission errors
- Run check_source_prerequisites with recheck=true and apply the generated SQL.
- Destination user needs CREATE on the schema plus INSERT/UPDATE/DELETE/TRUNCATE on Logbridge tables.

## Schema change (DDL)
- Added source columns appear automatically.
- Dropped/renamed columns or type changes: align the destination, then resync_table.

## Row counts differ (validation)
- Re-run when lag is near zero (counts are taken moments apart).
- Still different: resync_table (two-step; empties and reloads the destination table while streaming continues).

## Postgres replication slot growing
- A paused or stopped pipeline keeps its slot, and the source retains WAL. Resume it, or delete the pipeline and drop
  the slot (\`SELECT pg_drop_replication_slot('lb_<pipeline id>')\`) if it is no longer needed.
`;
