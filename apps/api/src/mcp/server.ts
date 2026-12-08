import type { Context, Hono } from "hono";
import { McpServer, ResourceTemplate, createMcpHandler, type McpRequestContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { PipelineInput, QualifiedTableName, TableSelection } from "@logbridge/contracts";
import type { Principal, RateLimiter } from "../auth.ts";
import type { Entities } from "../db/entities.ts";
import type { Logger } from "../logger.ts";
import type { Services } from "../services/services.ts";
import { ApiProblem, epochSeconds, newId, type Clock } from "../util.ts";
import { explainPipeline } from "./explain.ts";
import { QUICKSTART, RUNBOOKS } from "./docs.ts";

export interface McpDeps {
  services: Services;
  limiter: RateLimiter;
  log: Logger;
  db: Entities;
  clock?: Clock;
}

export const MCP_SERVER_INFO = { name: "logbridge", version: "0.1.0" };
const CONFIRM_TTL_SECONDS = 300;

/** Thrown inside tools to produce an `isError` result with a clear message. */
class ToolError extends Error {}

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const ok = (data: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  ...(data && typeof data === "object" && !Array.isArray(data) ? { structuredContent: data as Record<string, unknown> } : {}),
});

/**
 * MCP server at /mcp (spec 2026-07-28 via createMcpHandler; 2025-era clients get stateless serving).
 *
 * Safety rules (CLAUDE.md section 9):
 *  1. No credentials: there is no tool that creates or edits connections; connection settings only hold env var names.
 *  2. No row data: tools return metadata, counts and agent-masked errors only.
 *  3. Read-only tokens by default: write tools check scope before doing anything (and services re-check).
 *  4. resync_table is two-step: the first call returns a summary + confirmationId valid for 5 minutes.
 *  5. Every tool call is audited (token, tool, sanitized args, outcome) as `mcp.<tool>`.
 *  6. Origin is validated by the app-wide middleware; each token is rate limited.
 */
export function mountMcp(app: Hono, deps: McpDeps): void {
  const handler = createMcpHandler((ctx) => buildServer(principalOf(ctx), deps), {
    responseMode: "json",
    onerror: (err) => deps.log.warn("mcp error", { err: err.message }),
  });

  const serve = async (c: Context) => {
    const auth = c.req.header("authorization") ?? "";
    const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    if (!token.startsWith("lb_pat_")) {
      return c.json({ error: { code: "unauthorized", message: "MCP needs an API token (Settings > API tokens): Authorization: Bearer lb_pat_..." } }, 401, {
        "WWW-Authenticate": 'Bearer realm="logbridge"',
      });
    }
    const p = await deps.services.principalFromApiToken(token, "mcp");
    if (!p) return c.json({ error: { code: "unauthorized", message: "Invalid or revoked API token" } }, 401);
    const retry = deps.limiter.hit(p.actorId);
    if (retry) return c.json({ error: { code: "rate_limited", message: "Too many requests for this token" } }, 429, { "Retry-After": String(retry) });
    return handler.fetch(c.req.raw, { authInfo: { token: "[redacted]", clientId: p.actorId, scopes: [p.scope], extra: { principal: p } } });
  };
  app.all("/mcp", serve);
}

function principalOf(ctx: McpRequestContext): Principal {
  const p = ctx.authInfo?.extra?.principal as Principal | undefined;
  if (!p) throw new Error("unauthenticated MCP request reached the server factory");
  return p;
}

export function buildServer(p: Principal, deps: McpDeps): McpServer {
  const { services, db } = deps;
  const clock = deps.clock ?? { now: () => new Date() };
  const server = new McpServer(MCP_SERVER_INFO, {
    instructions:
      "Logbridge replicates databases (Postgres, MySQL) into warehouses (Snowflake, Postgres) using log-based CDC. " +
      "Use the read tools to inspect agents, connections, pipelines, lag and errors. Write tools need a write-scoped token. " +
      "Connections (and their credentials) can only be created in the Logbridge UI or REST API. resync_table is two-step: " +
      "call it once to get a summary and confirmationId, show the summary to the user, then call again with the confirmationId.",
  });

  /** Wraps a tool: scope check for writes, audit of every call, ApiProblem -> tool error. */
  const tool = <A>(name: string, write: boolean, fn: (args: A) => Promise<unknown>) =>
    async (args: A): Promise<ToolResult> => {
      if (write && p.scope !== "write") {
        await services.audit(p, `mcp.${name}`, "denied", { args, message: "write scope required" });
        return { isError: true, content: [{ type: "text", text: "This API token is read-only. Ask the user to create a write-scoped token in Logbridge (Settings > API tokens) to run write tools." }] };
      }
      try {
        const result = await fn(args);
        await services.audit(p, `mcp.${name}`, "ok", { args });
        return ok(result);
      } catch (err) {
        const message = err instanceof ApiProblem || err instanceof ToolError ? err.message : "Internal error";
        if (!(err instanceof ApiProblem) && !(err instanceof ToolError)) deps.log.error("mcp tool failed", { err, tool: name });
        await services.audit(p, `mcp.${name}`, err instanceof ApiProblem && err.status === 403 ? "denied" : "error", { args, message });
        return { isError: true, content: [{ type: "text", text: message }] };
      }
    };

  const pipelineId = z.string().describe("Pipeline id, e.g. pipe_abc123");
  const connectionId = z.string().describe("Connection id, e.g. conn_abc123");
  const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

  // ------------------------------------------------------------------ read tools
  server.registerTool("list_agents", { title: "List agents", description: "Agents (the Logbridge runtime inside the customer network) with status and last heartbeat.", inputSchema: z.object({}), annotations: readOnly },
    tool("list_agents", false, async () => ({ agents: await services.listAgents(p) })));

  server.registerTool("list_connections", { title: "List connections", description: "Source and destination connections (non-secret settings only; passwords live on the agent).", inputSchema: z.object({}), annotations: readOnly },
    tool("list_connections", false, async () => ({ connections: await services.listConnections(p) })));

  server.registerTool("list_source_tables", {
    title: "List source tables",
    description: "Tables visible on a source connection: name, row estimate, primary key, columns. Served from the agent's last listing; refresh=true asks the agent for a new one (ready within ~15 s).",
    inputSchema: z.object({ connectionId, refresh: z.boolean().optional() }),
    annotations: readOnly,
  }, tool("list_source_tables", false, async (a: { connectionId: string; refresh?: boolean }) => services.listSourceTables(p, a.connectionId, a.refresh ?? false)));

  server.registerTool("check_source_prerequisites", {
    title: "Check source prerequisites",
    description: "The SQL a DBA must run on the source (replication user, publication / binlog settings) and the latest check results. recheck=true asks the agent to re-run the checks.",
    inputSchema: z.object({ connectionId, recheck: z.boolean().optional() }),
    annotations: readOnly,
  }, tool("check_source_prerequisites", false, async (a: { connectionId: string; recheck?: boolean }) => services.sourcePrerequisites(p, a.connectionId, a.recheck ?? false)));

  server.registerTool("list_pipelines", { title: "List pipelines", description: "All pipelines with desired state and observed status.", inputSchema: z.object({}), annotations: readOnly },
    tool("list_pipelines", false, async () => ({ pipelines: await services.listPipelines(p) })));

  server.registerTool("get_pipeline_status", {
    title: "Get pipeline status",
    description: "Status of one pipeline: per-table phase and snapshot progress, lag, throughput, agent health, recent (masked) errors.",
    inputSchema: z.object({ pipelineId }),
    annotations: readOnly,
  }, tool("get_pipeline_status", false, async (a: { pipelineId: string }) => services.pipelineStatus(p, a.pipelineId)));

  server.registerTool("list_pipeline_errors", {
    title: "List pipeline errors",
    description: "Recent apply/capture errors for a pipeline, newest first. Values in messages are masked by the agent.",
    inputSchema: z.object({ pipelineId, limit: z.number().int().min(1).max(200).optional() }),
    annotations: readOnly,
  }, tool("list_pipeline_errors", false, async (a: { pipelineId: string; limit?: number }) => ({ errors: await services.pipelineErrors(p, a.pipelineId, a.limit ?? 20) })));

  server.registerTool("get_validation_report", {
    title: "Get validation report",
    description: "Latest (or a specific) row-count validation: source vs destination counts per table.",
    inputSchema: z.object({ pipelineId, validationId: z.string().optional() }),
    annotations: readOnly,
  }, tool("get_validation_report", false, async (a: { pipelineId: string; validationId?: string }) =>
    (await services.getValidationReport(p, a.pipelineId, a.validationId)) ?? { status: "none", message: "No validation has been run for this pipeline. Use run_validation." }));

  server.registerTool("explain_pipeline_issue", {
    title: "Explain pipeline issue",
    description: "Diagnoses a pipeline: checks agent health, status, table phases, lag, recent errors, prerequisites and validation, and suggests concrete next steps.",
    inputSchema: z.object({ pipelineId }),
    annotations: readOnly,
  }, tool("explain_pipeline_issue", false, async (a: { pipelineId: string }) => explainPipeline(services, p, a.pipelineId, clock.now())));

  // ------------------------------------------------------------------ write tools
  server.registerTool("create_pipeline", {
    title: "Create pipeline (draft)",
    description: "Creates a pipeline as a DRAFT between existing connections (use list_connections / list_source_tables first). It does not start replicating until start_pipeline.",
    inputSchema: PipelineInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, tool("create_pipeline", true, async (a: unknown) => services.createPipeline(p, a)));

  for (const [name, title, fn, description] of [
    ["start_pipeline", "Start pipeline", services.startPipeline, "Starts a draft pipeline: the agent snapshots the tables, then streams changes."],
    ["pause_pipeline", "Pause pipeline", services.pausePipeline, "Pauses a running pipeline. Changes keep accumulating in the source log and are applied on resume."],
    ["resume_pipeline", "Resume pipeline", services.resumePipeline, "Resumes a paused pipeline from where it stopped."],
  ] as const) {
    server.registerTool(name, { title, description, inputSchema: z.object({ pipelineId }), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
      tool(name, true, async (a: { pipelineId: string }) => fn(p, a.pipelineId)));
  }

  server.registerTool("add_tables", {
    title: "Add tables",
    description: "Adds tables to a pipeline. On a running pipeline the agent snapshots only the new tables. Postgres sources need them in the publication (see check_source_prerequisites).",
    inputSchema: z.object({ pipelineId, tables: z.array(TableSelection).min(1).max(500) }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, tool("add_tables", true, async (a: { pipelineId: string; tables: z.infer<typeof TableSelection>[] }) => services.addTables(p, a.pipelineId, a.tables)));

  server.registerTool("run_validation", {
    title: "Run validation",
    description: "Asks the agent to compare row counts, source vs destination. Read the result with get_validation_report after ~15-30 s.",
    inputSchema: z.object({ pipelineId, tables: z.array(QualifiedTableName).optional() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, tool("run_validation", true, async (a: { pipelineId: string; tables?: string[] }) => services.runValidation(p, a.pipelineId, a.tables)));

  server.registerTool("resync_table", {
    title: "Re-sync table (two-step)",
    description:
      "Empties the destination copy of one table and reloads it from the source while streaming continues. DESTRUCTIVE, so it takes two calls: " +
      "first without confirmationId (returns a summary and a confirmationId valid 5 minutes), then, after the user agrees, again with that confirmationId.",
    inputSchema: z.object({ pipelineId, table: QualifiedTableName, confirmationId: z.string().optional() }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, tool("resync_table", true, async (a: { pipelineId: string; table: string; confirmationId?: string }) => {
    const args = { pipelineId: a.pipelineId, table: a.table };
    if (!a.confirmationId) {
      const status = await services.pipelineStatus(p, a.pipelineId);
      if (!status.pipeline.tables.some((t) => t.table === a.table)) throw new ToolError(`Table ${a.table} is not part of pipeline ${a.pipelineId}.`);
      if (status.pipeline.desiredState === "draft") throw new ToolError("Start the pipeline before re-syncing a table.");
      const now = clock.now();
      const confirmationId = newId("cnf");
      const summary =
        `Re-sync ${a.table} in pipeline "${status.pipeline.name}" (${a.pipelineId}): the destination table will be emptied and reloaded ` +
        `from the source with a snapshot. Until the reload finishes, the destination has fewer rows than the source. Other tables are not affected.`;
      await db.Confirmation.create({
        confirmationId,
        orgId: p.orgId,
        tokenId: p.actorId,
        tool: "resync_table",
        args,
        summary,
        expiresAt: new Date(now.getTime() + CONFIRM_TTL_SECONDS * 1000).toISOString(),
        ttl: epochSeconds(now) + CONFIRM_TTL_SECONDS,
      }).go();
      return {
        confirmationRequired: true,
        summary,
        confirmationId,
        expiresInSeconds: CONFIRM_TTL_SECONDS,
        next: "Show the summary to the user. If they agree, call resync_table again with the same pipelineId, table and this confirmationId.",
      };
    }
    const c = (await db.Confirmation.get({ confirmationId: a.confirmationId }).go()).data;
    if (!c || c.orgId !== p.orgId || c.tokenId !== p.actorId || c.tool !== "resync_table") throw new ToolError("Unknown confirmationId. Call resync_table without confirmationId to get a new one.");
    if (new Date(c.expiresAt).getTime() < clock.now().getTime()) {
      await db.Confirmation.delete({ confirmationId: a.confirmationId }).go();
      throw new ToolError("This confirmation expired (5 minutes). Call resync_table without confirmationId to get a new one.");
    }
    const stored = c.args as { pipelineId: string; table: string };
    if (stored.pipelineId !== a.pipelineId || stored.table !== a.table) throw new ToolError("The confirmationId was issued for a different pipeline or table.");
    await db.Confirmation.delete({ confirmationId: a.confirmationId }).go(); // single use
    return services.resyncTable(p, a.pipelineId, a.table);
  }));

  // ------------------------------------------------------------------ resources
  server.registerResource("pipeline-config", new ResourceTemplate("logbridge://pipelines/{id}", {
    list: async () => ({
      resources: (await services.listPipelines(p)).map((x) => ({ uri: `logbridge://pipelines/${x.id}`, name: x.name, mimeType: "application/json" })),
    }),
  }), { title: "Pipeline configuration", description: "A pipeline's configuration (tables, options, state).", mimeType: "application/json" },
  async (uri, vars) => {
    const id = String(vars.id);
    const pipeline = await services.getPipeline(p, id);
    await services.audit(p, "mcp.resource.pipeline", "ok", { target: id });
    return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(pipeline, null, 2) }] };
  });

  server.registerResource("quickstart", "logbridge://docs/quickstart", { title: "Logbridge quickstart", mimeType: "text/markdown" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: QUICKSTART }] }));
  server.registerResource("runbooks", "logbridge://docs/runbooks", { title: "Logbridge runbooks", mimeType: "text/markdown" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: RUNBOOKS }] }));

  // ------------------------------------------------------------------ prompts
  server.registerPrompt("diagnose_pipeline", {
    title: "Diagnose a pipeline",
    description: "Walks through diagnosing a pipeline that is lagging, erroring or out of sync.",
    argsSchema: z.object({ pipelineId: z.string() }),
  }, ({ pipelineId: id }) => ({
    messages: [{
      role: "user" as const,
      content: {
        type: "text" as const,
        text:
          `Diagnose Logbridge pipeline ${id}. Call explain_pipeline_issue first, then get_pipeline_status and list_pipeline_errors as needed. ` +
          `Read logbridge://docs/runbooks for fixes. Explain the cause in plain words and propose concrete steps. ` +
          `Do not run write tools (resume, resync_table, ...) without my explicit go-ahead; for resync_table show me the confirmation summary first.`,
      },
    }],
  }));

  server.registerPrompt("setup_replication", {
    title: "Set up replication",
    description: "Guides setting up a new pipeline from an existing source connection to a destination.",
    argsSchema: z.object({ sourceConnectionId: z.string().optional(), destinationConnectionId: z.string().optional() }),
  }, (a) => ({
    messages: [{
      role: "user" as const,
      content: {
        type: "text" as const,
        text:
          `Help me set up Logbridge replication. Steps: list_connections (connections themselves are created in the UI, never here)` +
          `${a.sourceConnectionId ? `; use source ${a.sourceConnectionId}` : ""}${a.destinationConnectionId ? ` and destination ${a.destinationConnectionId}` : ""}; ` +
          `check_source_prerequisites and show me any SQL my DBA must run; list_source_tables and ask which tables I want; ` +
          `create_pipeline (draft); confirm with me, then start_pipeline; finally get_pipeline_status until tables are streaming.`,
      },
    }],
  }));

  return server;
}
