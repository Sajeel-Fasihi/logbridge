# Logbridge

> "Logbridge" is a working placeholder name (trademark/domain check pending before public launch).

Log-based CDC replication with a built-in MCP server. Reads database transaction logs and keeps warehouse tables
in sync; AI assistants can set up, monitor and repair pipelines through MCP with guardrails.
See [CLAUDE.md](CLAUDE.md) for scope, architecture and the week-1 plan.

## Layout

| Path | What |
|---|---|
| `apps/api` | Hono control-plane API (REST, agent sync, `/mcp` from Day 5) |
| `apps/web` | React UI (Day 4) |
| `packages/contracts` | Zod schemas shared by API, MCP and UI |
| `agent/` | Java 21 + Debezium agent that runs in the customer network |
| `e2e/` | docker-compose stack, seed SQL, (soon) workload generator and compare scripts |
| `infra/` | AWS CDK (week 2) |

## Run everything locally

Requires Docker Desktop (WSL2 backend, 8 GB+ memory).

```bash
cp .env.example .env        # optional: override local dev passwords
docker compose up --build
```

| Service | URL / port |
|---|---|
| API health | http://localhost:8787/v1/health |
| Postgres source | localhost:5433 (db `shop`) |
| MySQL source | localhost:3307 (db `shop`) |
| Postgres target | localhost:5434 (db `warehouse`) |
| DynamoDB Local | http://localhost:8000 |
| Mailpit | http://localhost:8025 |

The agent snapshots `public.customers`, `public.products`, `public.orders` from the Postgres source, then streams
changes into `postgres-target` (db `warehouse`, schema `public`). Each flush (every 30 s or 50k events) is applied
in one transaction with a `_lb_src_pos`-guarded upsert/delete; source offsets are committed only afterwards.

End-to-end checks (stack running):

```bash
pnpm --filter @logbridge/e2e compare --wait 120                       # full row-hash compare, source vs target
pnpm --filter @logbridge/e2e workload --rate 10000 --minutes 30       # mixed insert/update/delete load
pnpm --filter @logbridge/e2e kill-test --minutes 3 --kills 4 --rate 6000   # SIGKILL the agent under load, then compare
```

Snowflake connection check (once credentials exist; set the `LB_SF_*` variables, see `SnowflakeConfig.java`):

```bash
docker compose run --rm agent check-snowflake
```

## Develop

```bash
pnpm install
pnpm test          # contracts + API (Vitest)
pnpm typecheck
pnpm dev:api       # API on :8787 (set DYNAMODB_ENDPOINT=http://localhost:8000 DYNAMODB_AUTO_CREATE=true)
```

Agent (Java 21; or let Docker build it):

```bash
cd agent
gradle test               # unit tests
gradle integrationTest    # Testcontainers: real Postgres 16, needs Docker
```
