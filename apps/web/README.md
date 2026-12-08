# @logbridge/web

Data Integration UI: React 19 + Vite + TanStack Router/Query + Tailwind (shadcn-style components in
`src/components/ui`) + Recharts.

Every screen calls the REST API (`/v1`), never anything else; requests carry `x-logbridge-client: web` so the API
audits them with channel `ui`. Form rules come from the shared Zod contracts in `packages/contracts`.

Screens: sign-in (local dev login), Agents (register + docker one-liner), Connections (forms per type, test
connection, source prerequisites with generated SQL and re-check, source table listing), Pipelines list, New
pipeline wizard (source/destination, tables and column exclusion, options, review), Pipeline detail (status, lag
and throughput chart, per-table phase and snapshot progress, start/pause/resume, add tables, re-sync with
confirmation, validation, recent errors), Errors, Activity log, API tokens & MCP setup.

```powershell
pnpm --filter @logbridge/web dev        # http://localhost:5173, proxies /v1 and /mcp to API_URL (default :8787)
```

```powershell
pnpm --filter @logbridge/web test       # Vitest + Testing Library (jsdom), fake REST API
```

In Docker: the `web` service in `e2e/docker-compose.yml` (started by `docker compose up` from the repo root).
