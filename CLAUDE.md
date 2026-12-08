# Logbridge — project context for Claude Code

Read this file fully at the start of every session. It is the single source of truth for scope,
decisions and current state. Update the "Current state" section at the end of every session.

## 1. What we are building

Logbridge is a log-based CDC (change data capture) replication product with a built-in MCP server.
It reads database transaction logs and keeps warehouse tables in sync, and AI assistants
(Claude, Cursor, etc.) can set up, monitor and repair pipelines through MCP with guardrails.

- Owner / product lead: Sajeel Fasihi (ADLAB Solutions). Builder: Claude (this session). Team of two.
- Not a Qlik Replicate clone. Narrow, correct, demo-ready beta first.
- Positioning: warehouse-neutral CDC, flat price per source database, MCP-native and safe for agent writes,
  agent runs inside the customer network (BYOC). Not Fabric-first. Snowflake is the first destination.
- Competitive note: Fivetran (remote MCP server, Dec 2026) and Airbyte already ship MCP servers, so MCP alone is
  not the edge. Our edge: CDC-aware tools (lag, log position, snapshot progress, schema drift, validation),
  safe writes (scopes, two-step confirm, audit, no row data through MCP), flat pricing, BYOC.

### Launch pricing (for the pricing page)
| Tier | Price | Includes |
|---|---|---|
| Free | $0 | 1 source, 1 target, 5 GB/month, MCP read tools |
| Team | $399 per source database / month | Postgres, MySQL (SQL Server later); unlimited tables and targets; full MCP |
| Business | $899 per source database / month | + change-history tables, validation schedules, 99.9% control-plane SLA |
| Managed | Custom | ADLAB runs pipelines 24/7 |
MCP is included in every tier.

## 2. Week-1 goal (Tue 8 Dec - Mon 14 Dec 2026)

Working beta, running entirely locally (Docker Compose on Sajeel's Windows machine, inside WSL2):
- Sources: PostgreSQL 13+ and MySQL 8 (log-based CDC). SQL Server = Day 6 stretch only.
- Destinations: Snowflake (fully built with all settings; live testing waits until Sajeel creates the account)
  and a PostgreSQL destination used as the end-to-end test target in containers. BigQuery = stretch.
- Control plane: REST API + Data Integration UI + MCP server at /mcp, all local.
- AWS move happens in week 2. Write code so the move is a deployment, not a rewrite (see section 5).

### Out of scope for week 1
Oracle, Fabric, Databricks, Kafka, Iceberg, transformations beyond include/exclude tables and columns,
SSO, OAuth for MCP (API tokens instead), chunk-hash validation, live billing, Terraform, HA.

## 3. Environment (Windows)

- Develop inside WSL2 (Ubuntu). Keep the repo in the Linux filesystem (e.g. ~/code/logbridge), not /mnt/c,
  for file-watch and Docker performance.
- Docker Desktop with the WSL2 backend, at least 8 GB memory for Docker.
- Inside WSL: Node.js 22 + pnpm, Java 21 (Temurin) + Gradle wrapper, Git, Claude Code.
- Add .gitattributes with `* text=auto eol=lf` so scripts work in containers.
- Secrets only in git-ignored .env files. Never print or commit credentials.

## 4. Architecture

```
[Web UI (React)]      [AI assistants via MCP]
        \                    /
         REST API  <--  MCP server (/mcp)      <- one Hono app, one auth + audit layer
              |
        Metadata store (DynamoDB Local now, DynamoDB later)
              ^
              | agent syncs every 15 s over outbound HTTPS: configs down, metrics/errors up
              |  (no row data, no passwords cross this line)
   [Agent (Java, Docker), runs in customer network]
      Debezium Engine (snapshot + CDC, offsets on local disk)
        -> Batcher (per table, every 30 s or 50k events)
        -> Writers (stage, load, MERGE newest change per key; commit offsets after MERGE)
   Sources: Postgres, MySQL           Destinations: Snowflake, Postgres (test)
```

Design rule: every UI action is an API endpoint; every agent-safe API endpoint is also an MCP tool.
The UI and MCP never bypass the API layer.

## 5. Stack

### Local now -> AWS in week 2
| AWS service (week 2) | Local stand-in (week 1) |
|---|---|
| API Gateway + Lambda (Node 22, arm64) | Hono app on Node.js at localhost:8787 (same routes incl. /mcp) via @hono/node-server; Lambda via hono/aws-lambda adapter later |
| DynamoDB on-demand, single table | DynamoDB Local container (amazon/dynamodb-local), same table design |
| Cognito user pool | Local dev sign-in issuing signed JWTs behind one `AuthProvider` interface |
| S3 + CloudFront | Vite dev server at localhost:5173 proxying /v1 and /mcp |
| EventBridge Scheduler | In-process timer in the API |
| SES + Slack webhook | Mailpit container (axllent/mailpit) + optional Slack webhook |
| SSM Parameter Store | .env files |
| CloudWatch + Powertools | Structured JSON logs to stdout |
| ECR Public | Local docker build |
| AWS CDK v2 (TypeScript) | Not used yet; keep infra/ folder as placeholder |

### Languages and libraries
- TypeScript for everything we host: UI, API, MCP, (later) CDK. Java only for the agent (Debezium is Java).
- API: Hono, Zod, ElectroDB (DynamoDB), AWS SDK v3 DynamoDB client pointed at DynamoDB Local.
- MCP: official TypeScript SDK v2, package `@modelcontextprotocol/server`, `createMcpHandler`, serving spec
  revision 2026-07-28 (stateless Streamable HTTP; requests carry Mcp-Method / Mcp-Name headers).
  Verify current API names in the SDK docs before coding: https://ts.sdk.modelcontextprotocol.io/v2/
- UI: React 19 + Vite + TypeScript, TanStack Router + TanStack Query, Tailwind + shadcn/ui, Recharts.
- Shared contracts: `packages/contracts` holds Zod schemas for every resource/request; generate OpenAPI,
  MCP tool input schemas and UI types from them.
- Agent: Java 21, Debezium Engine 3.7 embedded (debezium-embedded, connector-postgres, connector-mysql),
  Snowflake JDBC driver, PostgreSQL JDBC (test destination), Jackson, java.net.http client.
- Tests: Vitest (TS), JUnit 5 + Testcontainers (Java), end-to-end scripts in e2e/.

### Repository layout
```
logbridge/
  apps/web            React UI (Data Integration section)
  apps/api            Hono app: REST, agent sync, /mcp; local server entry + (later) Lambda handler
  packages/contracts  Zod schemas -> OpenAPI, MCP schemas, UI types
  agent/              Java 21 + Debezium (Gradle)
  infra/              AWS CDK app (week 2)
  e2e/                docker-compose.yml, seed SQL, workload generator, compare scripts
  CLAUDE.md
```

## 6. Local test environment (docker-compose)
- postgres-source: postgres:16, `wal_level=logical`, `max_replication_slots=10`, `max_wal_senders=10`.
- mysql-source: mysql:8.4, `binlog_format=ROW`, `binlog_row_image=FULL`, `gtid_mode=ON`,
  `enforce_gtid_consistency=ON`, server-id set.
- postgres-target: postgres:16, the end-to-end destination while Snowflake is not available.
- dynamodb-local, mailpit, api, web, agent.
- One command for everything: `docker compose up`. Seed scripts create sample schemas (orders, customers,
  products) and a workload generator produces mixed inserts/updates/deletes at a set rate.

## 7. Destinations and their settings

### Snowflake (build fully now; live test later)
Connection settings (Zod schema in contracts; values live in the agent's .env, never in the control plane):
- account identifier (orgname-accountname), user, auth method: key-pair (private key path + optional
  passphrase, preferred) or password
- role, warehouse, database, schema (default schema for landed tables)
- staging: table stage (default) or named internal stage
- batch interval seconds (default 30), max events per batch (default 50,000), max file size
- delete mode: hard delete (default) or soft delete (`_lb_deleted` boolean)
- change history on/off (appends every event to `<table>__changes` before MERGE)
- identifier case: preserve source case (quoted) or upper-case
- timestamp handling: TIMESTAMP_NTZ in UTC (default) or TIMESTAMP_TZ
- query tag (default `logbridge`) for cost tracking
- create missing tables: on (default)
Write path: PUT batch file to stage -> COPY INTO temp table -> MERGE on primary key, updating only when
incoming `_lb_src_pos` > existing `_lb_src_pos`. Offsets are committed only after MERGE succeeds.
Testing now: unit tests for type mapping, DDL generation and MERGE SQL generation (snapshot tests),
plus a connection-check command. Live tests run as soon as the account exists.

### PostgreSQL destination (test target now, real product feature later)
Same contract; apply via `INSERT ... ON CONFLICT (pk) DO UPDATE ... WHERE excluded._lb_src_pos >
target._lb_src_pos`; deletes per delete mode.

### Hidden columns on every replicated table
`_lb_src_pos` (source log position, comparable), `_lb_synced_at`, `_lb_deleted` (soft-delete mode only).

## 8. Correctness design
1. Debezium `snapshot.mode=initial` hands off from snapshot to streaming.
2. Agent batches events per table (30 s or 50k events), writes gzip NDJSON to /data/batches.
3. Writer keeps only the newest change per key in a batch (unless change history is on) and MERGEs.
4. MERGE updates a row only if incoming `_lb_src_pos` is newer, so replays are harmless.
5. Debezium offsets committed only after the destination commit: at-least-once delivery, exactly-once result.
6. New source columns are added automatically; any other DDL pauses that table and raises an alert.
7. Validation (week 1): row counts per table, source vs destination, on demand.

## 9. Control plane

### Data model (DynamoDB single table `logbridge`)
| Entity | PK | SK | Notes |
|---|---|---|---|
| Org | ORG#<org> | META | plan, limits |
| User | ORG#<org> | USER#<user> | |
| API token | TOKEN#<sha256> | META | scope read/write, owner, last used; GSI per org |
| Agent | ORG#<org> | AGENT#<agent> | version, last heartbeat; GSI by token hash |
| Connection | ORG#<org> | CONN#<conn> | non-secret settings only |
| Pipeline | ORG#<org> | PIPE#<pipe> | desired state, options |
| Table state | PIPE#<pipe> | TABLE#<schema.table> | snapshot progress, last position |
| Metric point | PIPE#<pipe> | METRIC#<ts> | lag, rows/min; TTL 30 days |
| Apply error | PIPE#<pipe> | ERR#<ts>#<id> | values masked; TTL 30 days |
| Audit entry | ORG#<org> | AUDIT#<ts>#<id> | actor + channel (UI/API/MCP); TTL 365 days |
| MCP confirmation | CONFIRM#<id> | META | TTL 5 minutes |

### Agent protocol
`POST /v1/agent/sync` every 15 s with agent token: sends heartbeat, metrics, new errors; receives desired
pipeline configs and commands (pause, resume, resync table, run validation).

### Data Integration UI screens
Agents (docker run one-liner with enrollment token; status), Connections (forms per type; Test connection
runs on the agent), Source prerequisites (generates the SQL a DBA must run; re-checks), New pipeline wizard
(source, destination, tables/columns, options), Pipelines list, Pipeline detail (per-table state, snapshot
progress, lag chart, start/pause/resume, re-sync table), Errors, Validation, Activity log, Settings (API tokens,
MCP connection instructions).

### MCP tools (16)
Read: list_agents, list_connections, list_source_tables, check_source_prerequisites, list_pipelines,
get_pipeline_status, list_pipeline_errors, get_validation_report, explain_pipeline_issue.
Write (write scope): create_pipeline (draft only), start_pipeline, pause_pipeline, resume_pipeline,
add_tables, run_validation, resync_table (two-step confirm).
Resources: `logbridge://pipelines/{id}` config, quickstart and runbooks. Prompts: diagnose_pipeline,
setup_replication.

### MCP safety rules (non-negotiable)
1. No credentials through MCP; connections are created in the UI/API only.
2. No row data through MCP; metadata, counts and masked errors only.
3. Read-only tokens by default; write needs an explicitly write-scoped token.
4. Destructive tools need two steps: first call returns a summary + confirmation id (expires in 5 min).
5. Every MCP call is audited (token, tool, args, result) and shown in the Activity log.
6. Validate Origin header (403 if invalid), per-token rate limits.
Local MCP testing: Claude Code connects to http://localhost:8787/mcp with a bearer token. Claude Desktop custom
connectors need a public HTTPS URL; use a temporary tunnel only for that test.

## 10. Day plan
- Day 1 Tue 8: monorepo scaffold, contracts package, docker-compose stack, API health check, Java agent
  skeleton capturing Postgres into batch files.
- Day 2 Wed 9: writers (Postgres test destination + Snowflake SQL generation), offsets after commit,
  Postgres -> Postgres-target end-to-end test, agent kill/restart test.
- Day 3 Thu 10: API (orgs, tokens, agents, connections, pipelines, agent sync); agent pulls config from API;
  MySQL source; prerequisite checks.
- Day 4 Fri 11: Data Integration UI screens; add-column handling; evening review against definition of done.
- Day 5 Sat 12: MCP server with all tools, scopes, two-step confirm, Origin check, rate limits, audit log.
- Day 6 Sun 13: row-count validation; correctness suite (30-min mixed workload, full compare); overnight soak;
  stretch only if all green: SQL Server source, BigQuery destination.
- Day 7 Mon 14: soak results, quickstart, MCP setup guide, pricing page, clean-install run, tag beta, demo.

### Cut list if behind at the Day 4 review (in order)
1. SQL Server / BigQuery stretch 2. explain_pipeline_issue + MCP prompts 3. change-history tables
4. Activity screen (audit stays in API/MCP) 5. MySQL source.

## 11. Definition of done (week 1)
- docker compose up on a fresh machine starts everything; a user signs in, registers an agent, and has a
  Postgres pipeline running in under 15 minutes.
- Postgres and MySQL each replicate a 1M-row table to the Postgres destination with matching row counts.
- 10,000 mixed changes/min for 30 minutes: zero missing or extra rows after full compare.
- Killing the agent mid-batch then restarting: zero missing or duplicate rows.
- New source column appears in the destination within 2 minutes without restarts.
- p95 lag under 60 s at 1,000 changes/s on one agent.
- From Claude Code with an API token: list pipelines, diagnose a broken one, create and start one, re-sync a
  table with confirmation. Read-only tokens cannot run write tools. No MCP response contains a password or row value.
- Every UI, API and MCP action appears in the Activity log.
- Snowflake writer: SQL generation tests pass and the connection-check command works once credentials exist.
- Quickstart, MCP setup guide and pricing page done.

## 12. Working agreement
- Sajeel reviews and merges; Claude never pushes directly to main without his go-ahead.
- Every change lands with tests; the end-to-end test runs before merge.
- Three checkpoints a day: morning goal, midday review, evening demo.
- Correctness tests are never cut to save time.
- Ask Sajeel before adding any dependency on a paid service.

## 13. Current state
- 2026-12-07: Plan agreed in claude.ai chat. Name chosen: Logbridge (do a trademark and domain check before
  public launch). Repo to be created as `logbridge`. Nothing built yet. Next: Day 1 tasks.
- 2026-12-07 (Day 1, started a day early): branch `day1-scaffold` (local, not pushed). "Logbridge" stays a
  placeholder name. Repo currently lives at C:\Users\T15\Documents\Office\work\logbride (Windows FS, not WSL yet).
  Remote: github.com/Sajeel-Fasihi/logbridge (empty).
  - Done + verified: pnpm monorepo; packages/contracts (Zod: connections with secrets as env-var names only,
    pipelines, table state, metrics, errors, agent sync, change event, health) 9 tests; apps/api Hono app with
    /v1/health (DynamoDB check, 503 when degraded) + /v1/health/live, JSON logger, env config, DynamoDB table
    auto-create (pk/sk + gsi1, ttl) 6 tests; typecheck clean.
  - Done + verified: agent/ (Debezium 3.7.1.Final embedded, Postgres pgoutput, per-table Batcher -> gzip NDJSON
    + manifest per flush, offsets marked only after the sink applies a flush): 19 unit tests + PostgresCaptureIT
    (Testcontainers) pass. `docker compose up --build` brings all 7 services up healthy (project name
    `logbridge`); agent snapshots 6,200 seed rows then streams. `bash e2e/smoke-capture.sh` passes (srcPos keeps
    increasing across an agent restart, no replay after a committed flush).
  - No local JDK 21: build/test the agent in Docker, e.g.
    `docker run --rm -v "$PWD/agent:/src" -v lb-gradle-cache:/home/gradle/.gradle -w /src gradle:9.9.3-jdk21-noble gradle test`;
    integration tests additionally need `-v /var/run/docker.sock:/var/run/docker.sock
    -e TESTCONTAINERS_HOST_OVERRIDE=host.docker.internal -e TESTCONTAINERS_RYUK_DISABLED=true` and `gradle integrationTest`.
  - Decision: `_lb_src_pos` for Postgres = 20-digit lastCommitLsn + 20-digit change LSN (from source.sequence);
    snapshot rows = 40 zeros. Verified: lastCommitLsn is restored from offsets after restart. The very first
    streamed transaction after a fresh snapshot has lastCommitLsn = 0, which is still above the snapshot's zeros.
  - Versions: Node 22 target (machine has 26), TypeScript 6.0.3, Zod 4, Hono 4.13, Vitest 5, JUnit 5.13,
    Testcontainers 2.0.5, Gradle image 9.9.3-jdk21.
- 2026-12-08 (Day 2, local branch `day2-writers` on top of `day1-scaffold`; nothing pushed yet: pushing `main`
  was blocked by the permission classifier, so Sajeel pushes `main` + branches himself or grants permission).
  - Done + verified: agent/writer (TypeResolver -> destination-neutral ColumnType, ValueConverter to ISO/hex text,
    newest-per-key dedup); PostgresWriter (COPY into temp stage -> change history -> upsert ON CONFLICT with
    `_lb_src_pos` guard -> guarded hard delete or soft delete; one transaction per flush; auto add-column);
    SnowflakeWriter + SnowflakeSql (PUT -> COPY INTO temp -> MERGE with QUALIFY latest-per-key; DDL/PUT/COPY run
    before BEGIN because Snowflake DDL auto-commits; one stage folder per flush+table) and `check-snowflake`
    command. Applied batch files are deleted (LB_KEEP_BATCHES=true keeps them). Debezium now propagates source
    column types so NUMERIC(p,s) survives.
  - Tests: agent 28 unit (incl. 18 SQL snapshot files in agent/src/test/resources/snapshots) + 5 integration
    (PostgresCaptureIT, PostgresWriterIT: replays, hard/soft delete, change history, add column, atomic rollback).
  - e2e package (`@logbridge/e2e`): compare.ts (full per-row md5 diff by PK), workload.ts (mixed changes at a
    rate), kill-test.ts (SIGKILL agent under load, then compare). Results: snapshot 6,200 rows exact match;
    kill-test 6k/min x 3 min x 4 kills PASS (17.2k changes); 10k/min x 2 min x 8 kills with 2 s batches PASS
    (17.9k changes). Old e2e/smoke-capture.sh removed (batch files are now deleted after apply).
  - Open: Snowflake table-stage quoting `@"DB"."SCHEMA"."%table"` and unbounded NUMERIC -> NUMBER(38,10) need
    confirming in the live test. Snowflake soft-delete/history paths are snapshot-tested only.
  - Next: Day 3 (API: orgs, tokens, agents, connections, pipelines, agent sync; agent pulls config from API;
    MySQL source with a comparable srcPos; prerequisite checks).
- 2026-12-08 (Milestone 3, branch `m3-control-plane` on top of `day2-writers`; PRs 1 and 2 open, unmerged).
  - Done + verified: control-plane API (dev-login JWT sessions, API tokens read/write, agents, connections with
    env-var-name secrets only, pipelines with configVersion/desiredState, agent sync with commands, audit log).
  - Agent managed mode (LB_API_URL + LB_AGENT_TOKEN): AgentRuntime syncs every 15 s, PipelineManager reconciles
    pipelines, CommandExecutor runs pause/resume, resync_table, run_validation, test_connection, list_tables,
    check_prerequisites. Errors are masked (ErrorMasker) before leaving the agent. Without those env vars the agent
    runs standalone from env config as before.
  - MySQL source (MySqlDialect; srcPos = binlog file index(10) + pos(20) + row(10)), prerequisite checks for both
    sources, row-count validation, resync_table = truncate + Debezium blocking snapshot via file signal (completion
    from notification sink). Postgres resync after a restart needs `pg_logical_emit_message` nudge (idle source).
  - MCP server at /mcp (`@modelcontextprotocol/server` 2.4.0): all 16 tools, 3 resources, 2 prompts, read/write
    scopes, two-step resync confirmation (5 min, single use, same token), Origin check, per-token rate limit,
    audit of every call.
  - Tests: agent unit + integration (PostgresPipelineIT, MySqlPipelineIT incl. restart/resync/add-table); API 25,
    contracts 9. `pnpm --filter @logbridge/e2e managed` (agent-managed compose profile) PASS: both sources,
    3k/min workload, full compare zero diffs, validation, damage + resync, zero diffs.
  - Note: API generates a random JWT_SECRET if unset, so sessions reset when the api container restarts.
  - Next: Data Integration UI (apps/web), then the correctness suite/soak, docs, pricing page.
  - Later the same day: fixed a data-loss bug (commit 99e18a9, also on PR 3): Debezium notification records were
    committed while nothing was buffered; their offset lacks the in-progress snapshot flag, so a restart after a
    failed first flush skipped the initial snapshot. Notification records are never committed now (FailedFlushIT).
    Postgres writer creates a missing destination schema.
- 2026-12-08 (Milestone 4, branch `m4-web-ui` on top of `m3-control-plane`): Data Integration UI in apps/web
  (React 19, Vite 8, TanStack Router/Query, Tailwind 4 with shadcn-style components, Recharts; lucide-react pinned
  to 1.88.0 because pnpm's minimum-release-age gate rejected the newest release, do not loosen that gate).
  - Screens: sign-in, Agents, Connections (+ new/detail with test, prerequisites, tables), Pipelines, New pipeline
    wizard (tables + column exclusion, options), Pipeline detail (lag chart, per-table state, start/pause/resume,
    add tables, re-sync with confirm, validation, errors), Errors, Activity log, API tokens & MCP setup.
  - `web` compose service on :5173 (Vite dev server proxying /v1 and /mcp to the api container).
  - Tests: 13 Vitest/Testing Library tests (fake REST API). Verified in the browser against the live stack:
    UI-created agent + connections + pipeline, workload 3k/min, full compare zero diffs, validation, re-sync.
  - Known: `auth.login` is always audited with channel ui; bundle is one 944 kB chunk (fine for beta).
  - Next: correctness suite / soak (DoD: 1M rows, 10k changes/min for 30 min, p95 lag), docs (quickstart, MCP
    guide), pricing page, GitHub Actions CI.
