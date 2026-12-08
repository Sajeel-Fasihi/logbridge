import type { Principal } from "../auth.ts";
import type { Services } from "../services/services.ts";

export interface Finding {
  severity: "critical" | "warning" | "info";
  finding: string;
  suggestion: string;
}

const LAG_WARN_SECONDS = 120;

/**
 * Rule-based diagnosis of a pipeline from metadata only (status, table phases, lag, masked errors, prerequisite
 * results, validation counts). Shared by the explain_pipeline_issue MCP tool and the UI.
 */
export async function explainPipeline(services: Services, p: Principal, pipelineId: string, now: Date) {
  const s = await services.pipelineStatus(p, pipelineId);
  const findings: Finding[] = [];
  const pipe = s.pipeline;

  if (pipe.desiredState === "draft") {
    findings.push({ severity: "info", finding: "The pipeline is a draft and has never been started.", suggestion: "Review the tables and options, then call start_pipeline." });
  }
  if (pipe.desiredState === "paused") {
    findings.push({ severity: "info", finding: "The pipeline is paused by a user.", suggestion: "Call resume_pipeline when ready. Source logs keep growing while paused (Postgres replication slots retain WAL)." });
  }

  if (!s.agent) {
    findings.push({ severity: "critical", finding: "The agent that runs this pipeline no longer exists.", suggestion: "Register a new agent and recreate the connections on it." });
  } else if (s.agent.status !== "online" && pipe.desiredState === "running") {
    const seen = s.agent.lastHeartbeatAt ? `last heartbeat ${s.agent.lastHeartbeatAt}` : "it has never connected";
    findings.push({
      severity: "critical",
      finding: `Agent ${s.agent.name} is ${s.agent.status} (${seen}). Nothing replicates while the agent is down.`,
      suggestion: "Check the agent container on the customer host (docker ps / docker logs logbridge-agent) and its outbound HTTPS access to the API.",
    });
  }

  if (pipe.status === "error") {
    findings.push({ severity: "critical", finding: "The agent reports the pipeline in error state; it retries automatically with backoff.", suggestion: "See the most recent errors below for the cause." });
  }

  const kinds = new Map<string, { count: number; latest: string; table?: string }>();
  for (const e of s.recentErrors) {
    const k = kinds.get(e.kind) ?? { count: 0, latest: e.message, ...(e.table ? { table: e.table } : {}) };
    k.count++;
    kinds.set(e.kind, k);
  }
  const advice: Record<string, string> = {
    connection: "The agent cannot reach a database. Check host/port, firewall, and that the database is up; credentials are read from the agent's env vars.",
    permission: "A database user lacks a privilege. Run check_source_prerequisites (recheck=true) and apply the generated GRANTs; for the destination, grant CREATE/INSERT/UPDATE/DELETE on the schema.",
    constraint: "The destination rejected rows because of a constraint the source does not have (e.g. an extra unique index or NOT NULL). Drop the extra constraint on the destination, then resync_table if rows are missing.",
    type_mismatch: "A value did not fit the destination column type (often a manual ALTER on the destination). Align the column type with the source, then resync_table.",
    ddl: "A table or column is missing or changed. New source columns are added automatically; other DDL (drops, renames, type changes) needs a resync_table of that table.",
    unknown: "Check the full error text; if it persists, restart the agent container.",
  };
  for (const [kind, k] of kinds) {
    findings.push({
      severity: "warning",
      finding: `${k.count} recent ${kind} error(s)${k.table ? ` on ${k.table}` : ""}. Latest: ${k.latest.slice(0, 400)}`,
      suggestion: advice[kind] ?? advice.unknown!,
    });
  }

  for (const t of s.tables) {
    if (t.phase === "error") findings.push({ severity: "critical", finding: `Table ${t.table} is in error.${t.message ? ` ${t.message}` : ""}`, suggestion: "Fix the cause shown, then resync_table for this table." });
    if (t.phase === "paused_ddl") findings.push({ severity: "warning", finding: `Table ${t.table} is paused after a schema change the agent cannot apply automatically.`, suggestion: "Align the destination table, then resync_table." });
    if (t.phase === "resyncing") findings.push({ severity: "info", finding: `Table ${t.table} is being re-synced (${t.snapshotRowsDone} rows loaded so far).`, suggestion: "Wait for it to return to streaming; the destination copy is incomplete until then." });
    if (t.phase === "snapshotting") findings.push({ severity: "info", finding: `Table ${t.table} is in its initial snapshot (${t.snapshotRowsDone} rows loaded so far).`, suggestion: "Wait; large tables can take a while." });
  }

  if (s.lagSeconds !== null && s.lagSeconds > LAG_WARN_SECONDS) {
    findings.push({
      severity: "warning",
      finding: `Replication lag is ${Math.round(s.lagSeconds)} s.`,
      suggestion: "The agent is behind: check destination warehouse size / load, lower batchIntervalSeconds for latency, or raise maxEventsPerBatch for throughput.",
    });
  }
  if (s.metricsAt && pipe.desiredState === "running" && now.getTime() - new Date(s.metricsAt).getTime() > 5 * 60_000) {
    findings.push({ severity: "warning", finding: `No metrics since ${s.metricsAt}.`, suggestion: "The agent may be stuck or offline; check its logs." });
  }

  const src = await services.sourcePrerequisites(p, pipe.sourceConnectionId).catch(() => null);
  const failed = (src?.lastCheck?.checks as { name: string; ok: boolean; detail: string }[] | undefined)?.filter((c) => !c.ok) ?? [];
  if (failed.length) {
    findings.push({
      severity: "warning",
      finding: `Last source prerequisite check failed: ${failed.map((c) => `${c.name} (${c.detail})`).join("; ").slice(0, 600)}`,
      suggestion: "Run the SQL from check_source_prerequisites on the source, then recheck.",
    });
  }

  const v = await services.getValidationReport(p, pipelineId).catch(() => null);
  const mismatched = v?.tables?.filter((t) => !t.match) ?? [];
  if (v?.status === "done" && mismatched.length) {
    findings.push({
      severity: "warning",
      finding: `Last validation (${v.completedAt ?? v.at}) found count differences: ${mismatched.map((t) => `${t.table} source=${t.sourceRows} dest=${t.destinationRows}`).join(", ").slice(0, 600)}`,
      suggestion: "If the source was busy, re-run run_validation when lag is near zero. A persistent difference means rows were lost or added at the destination: resync_table.",
    });
  }

  if (!findings.length) {
    findings.push({ severity: "info", finding: "No problems found: the agent is online and all tables are streaming.", suggestion: "Optionally run run_validation to confirm row counts." });
  }
  const order = { critical: 0, warning: 1, info: 2 } as const;
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return {
    pipelineId,
    name: pipe.name,
    desiredState: pipe.desiredState,
    status: pipe.status,
    lagSeconds: s.lagSeconds,
    healthy: !findings.some((f) => f.severity !== "info"),
    findings,
  };
}
