import {
  AgentSyncRequest,
  ConnectionInput,
  isDestinationType,
  isSourceType,
  PipelineInput,
  type AgentCommand,
  type AgentSyncResponse,
  type ApiTokenInfo,
  type AuditEntry,
  type Connection,
  type ConnectionType,
  type Pipeline,
  type PipelineStatus,
  type TableSelection,
  type TokenScope,
  type ValidationReport,
} from "@logbridge/contracts";
import type { AuthProvider, Principal } from "../auth.ts";
import type { Entities } from "../db/entities.ts";
import type { Logger } from "../logger.ts";
import { ApiProblem, conflict, DAY, epochSeconds, forbidden, newId, newSecret, notFound, parse, sha256, type Clock } from "../util.ts";
import { prerequisiteSql } from "./prerequisites.ts";

export interface ServiceDeps {
  db: Entities;
  clock: Clock;
  log: Logger;
  auth: AuthProvider;
  /** URL agents use to reach the API (put into the docker run one-liner). */
  agentApiUrl: string;
  agentImage: string;
}

/** Omit distributed over the AgentCommand union (plain Omit collapses the union). */
type NewCommand = AgentCommand extends infer C ? (C extends AgentCommand ? Omit<C, "id"> : never) : never;

const AGENT_ONLINE_SECONDS = 60;
const SENSITIVE_KEY = /pass|secret|token|key|credential/i;

/** Drop anything that looks like a secret before it is written to the audit log. */
export function sanitizeArgs(v: unknown, depth = 0): unknown {
  if (depth > 6 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => sanitizeArgs(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    // `passwordEnv` / `privateKeyPath` hold env var names / paths, not secrets, but redact anyway: cheap and safe.
    out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : sanitizeArgs(val, depth + 1);
  }
  return out;
}

export function createServices(deps: ServiceDeps) {
  const { db, clock, log } = deps;
  const nowIso = () => clock.now().toISOString();

  // ---------------------------------------------------------------- audit
  async function audit(
    p: Principal,
    action: string,
    outcome: AuditEntry["outcome"],
    opts: { target?: string; args?: unknown; message?: string } = {},
  ) {
    const at = nowIso();
    try {
      await db.Audit.create({
        orgId: p.orgId,
        auditId: newId("aud"),
        at,
        actorType: p.kind,
        actorId: p.actorId,
        actorName: p.actorName,
        channel: p.channel,
        action,
        target: opts.target,
        args: opts.args === undefined ? undefined : sanitizeArgs(opts.args),
        outcome,
        message: opts.message?.slice(0, 1000),
        ttl: epochSeconds(clock.now()) + 365 * DAY,
      }).go();
    } catch (err) {
      // Auditing must never be silently lost: log loudly. The action itself already happened.
      log.error("audit write failed", { err, action, orgId: p.orgId });
    }
  }

  /**
   * Wraps a mutating action: checks write scope, runs it, and audits the outcome (ok / denied / error).
   * Read-only actions called from MCP are audited by the MCP layer itself (every MCP call is audited).
   */
  async function mutate<T>(p: Principal, action: string, target: string | undefined, args: unknown, fn: () => Promise<T>): Promise<T> {
    if (p.scope !== "write") {
      await audit(p, action, "denied", { target, args, message: "write scope required" });
      throw forbidden("This token is read-only. Create a write-scoped token to run this action.");
    }
    try {
      const result = await fn();
      await audit(p, action, "ok", { target, args });
      return result;
    } catch (err) {
      const message = err instanceof ApiProblem ? `${err.code}: ${err.message}` : "internal error";
      await audit(p, action, err instanceof ApiProblem && err.status === 403 ? "denied" : "error", { target, args, message });
      throw err;
    }
  }

  // ---------------------------------------------------------------- auth / users
  async function devLogin(email: string, name?: string) {
    const normalized = email.trim().toLowerCase();
    const existing = (await db.User.query.byEmail({ email: normalized }).go()).data[0];
    let orgId: string;
    let userId: string;
    if (existing) {
      orgId = existing.orgId;
      userId = existing.userId;
    } else {
      orgId = newId("org");
      userId = newId("usr");
      const at = nowIso();
      await db.Org.create({ orgId, name: `${normalized.split("@")[0]}'s org`, plan: "free", createdAt: at }).go();
      await db.User.create({ orgId, userId, email: normalized, name, createdAt: at }).go();
    }
    const org = (await db.Org.get({ orgId }).go()).data!;
    const token = await deps.auth.issue({ userId, orgId, email: normalized });
    const p: Principal = { kind: "user", orgId, actorId: userId, actorName: normalized, scope: "write", channel: "ui" };
    await audit(p, "auth.login", "ok");
    return { token, user: { userId, email: normalized, name }, org: { orgId, name: org.name, plan: org.plan ?? "free" } };
  }

  async function me(p: Principal) {
    const org = (await db.Org.get({ orgId: p.orgId }).go()).data;
    if (!org) throw notFound("Org");
    return { principal: { kind: p.kind, actorId: p.actorId, actorName: p.actorName, scope: p.scope }, org: { orgId: org.orgId, name: org.name, plan: org.plan } };
  }

  /** Resolve a PAT to a principal. Updates lastUsedAt at most once a minute. */
  async function principalFromApiToken(secret: string, channel: "api" | "mcp"): Promise<Principal | null> {
    const t = (await db.ApiToken.get({ tokenHash: sha256(secret) }).go()).data;
    if (!t) return null;
    const now = clock.now();
    if (!t.lastUsedAt || now.getTime() - Date.parse(t.lastUsedAt) > 60_000) {
      await db.ApiToken.patch({ tokenHash: t.tokenHash }).set({ lastUsedAt: now.toISOString() }).go().catch(() => {});
    }
    return { kind: "token", orgId: t.orgId, actorId: t.tokenId, actorName: t.name, scope: t.scope, channel };
  }

  async function principalFromAgentToken(secret: string): Promise<Principal | null> {
    const a = (await db.Agent.query.byToken({ tokenHash: sha256(secret) }).go()).data[0];
    if (!a) return null;
    return { kind: "agent", orgId: a.orgId, actorId: a.agentId, actorName: a.name, scope: "read", channel: "agent" };
  }

  async function principalFromSession(token: string, channel: "ui" | "api"): Promise<Principal | null> {
    const claims = await deps.auth.verify(token);
    if (!claims) return null;
    return { kind: "user", orgId: claims.orgId, actorId: claims.userId, actorName: claims.email, scope: "write", channel };
  }

  // ---------------------------------------------------------------- API tokens
  const tokenInfo = (t: { tokenId: string; name: string; scope: TokenScope; prefix: string; createdAt: string; lastUsedAt?: string }): ApiTokenInfo => ({
    tokenId: t.tokenId,
    name: t.name,
    scope: t.scope,
    prefix: t.prefix,
    createdAt: t.createdAt,
    ...(t.lastUsedAt ? { lastUsedAt: t.lastUsedAt } : {}),
  });

  function requireUser(p: Principal) {
    if (p.kind !== "user") throw forbidden("Only signed-in users can manage API tokens.");
  }

  async function listTokens(p: Principal) {
    const r = await db.ApiToken.query.byOrg({ orgId: p.orgId }).go({ pages: "all" });
    return r.data.map(tokenInfo);
  }

  async function createToken(p: Principal, input: { name: string; scope: TokenScope }) {
    requireUser(p);
    return mutate(p, "token.create", undefined, input, async () => {
      const secret = newSecret("lb_pat");
      const t = {
        tokenHash: sha256(secret),
        tokenId: newId("tok"),
        orgId: p.orgId,
        name: input.name,
        scope: input.scope,
        prefix: secret.slice(0, 11),
        createdBy: p.actorId,
        createdAt: nowIso(),
      };
      await db.ApiToken.create(t).go();
      return { ...tokenInfo(t), token: secret };
    });
  }

  async function revokeToken(p: Principal, tokenId: string) {
    requireUser(p);
    return mutate(p, "token.revoke", tokenId, undefined, async () => {
      const t = (await db.ApiToken.query.byOrg({ orgId: p.orgId, tokenId }).go()).data[0];
      if (!t) throw notFound("Token");
      await db.ApiToken.delete({ tokenHash: t.tokenHash }).go();
      return { revoked: true };
    });
  }

  // ---------------------------------------------------------------- agents
  function agentStatus(lastHeartbeatAt?: string) {
    if (!lastHeartbeatAt) return "pending" as const;
    return clock.now().getTime() - Date.parse(lastHeartbeatAt) < AGENT_ONLINE_SECONDS * 1000 ? ("online" as const) : ("offline" as const);
  }

  const agentDto = (a: { agentId: string; name: string; version?: string; lastHeartbeatAt?: string; createdAt: string }) => ({
    id: a.agentId,
    name: a.name,
    version: a.version,
    status: agentStatus(a.lastHeartbeatAt),
    lastHeartbeatAt: a.lastHeartbeatAt,
    createdAt: a.createdAt,
  });

  async function listAgents(p: Principal) {
    const r = await db.Agent.query.primary({ orgId: p.orgId }).go({ pages: "all" });
    return r.data.map(agentDto);
  }

  async function getAgentRaw(p: Principal, agentId: string) {
    const a = (await db.Agent.get({ orgId: p.orgId, agentId }).go()).data;
    if (!a) throw notFound("Agent");
    return a;
  }

  async function createAgent(p: Principal, input: { name: string }) {
    return mutate(p, "agent.create", undefined, input, async () => {
      const secret = newSecret("lb_agt");
      const agentId = newId("agt");
      await db.Agent.create({ orgId: p.orgId, agentId, name: input.name, tokenHash: sha256(secret), createdAt: nowIso() }).go();
      const dockerRun = [
        "docker run -d --name logbridge-agent --restart unless-stopped",
        "  -v logbridge-agent-data:/data",
        `  -e LB_API_URL=${deps.agentApiUrl}`,
        `  -e LB_AGENT_TOKEN=${secret}`,
        "  --env-file ./logbridge-secrets.env",
        `  ${deps.agentImage}`,
      ].join(" \\\n");
      return { agentId, name: input.name, token: secret, dockerRun };
    });
  }

  async function deleteAgent(p: Principal, agentId: string) {
    return mutate(p, "agent.delete", agentId, undefined, async () => {
      await getAgentRaw(p, agentId);
      const conns = (await db.Connection.query.primary({ orgId: p.orgId }).go({ pages: "all" })).data.filter((c) => c.agentId === agentId);
      if (conns.length) throw conflict(`Agent is used by ${conns.length} connection(s); delete them first.`);
      await db.Agent.delete({ orgId: p.orgId, agentId }).go();
      return { deleted: true };
    });
  }

  // ---------------------------------------------------------------- connections
  type ConnRow = Awaited<ReturnType<typeof getConnectionRaw>>;
  const connectionDto = (c: ConnRow) =>
    ({
      id: c.connectionId,
      type: c.type,
      name: c.name,
      agentId: c.agentId,
      settings: c.settings,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      ...(c.lastTest ? { lastTest: c.lastTest } : {}),
    }) as Connection;

  async function getConnectionRaw(p: Principal, connectionId: string) {
    const c = (await db.Connection.get({ orgId: p.orgId, connectionId }).go()).data;
    if (!c) throw notFound("Connection");
    return c;
  }

  async function listConnections(p: Principal) {
    const r = await db.Connection.query.primary({ orgId: p.orgId }).go({ pages: "all" });
    return r.data.map(connectionDto);
  }

  async function getConnection(p: Principal, id: string) {
    return connectionDto(await getConnectionRaw(p, id));
  }

  async function createConnection(p: Principal, raw: unknown) {
    const input = parse(ConnectionInput, raw);
    return mutate(p, "connection.create", undefined, input, async () => {
      await getAgentRaw(p, input.agentId);
      const at = nowIso();
      const row = {
        orgId: p.orgId,
        connectionId: newId("conn"),
        agentId: input.agentId,
        name: input.name,
        type: input.type,
        settings: input.settings,
        createdAt: at,
        updatedAt: at,
      };
      await db.Connection.create(row).go();
      return connectionDto(row as ConnRow);
    });
  }

  async function updateConnection(p: Principal, id: string, raw: unknown) {
    const existing = await getConnectionRaw(p, id);
    const input = parse(ConnectionInput, { agentId: existing.agentId, type: existing.type, name: existing.name, ...(raw as object) });
    if (input.type !== existing.type) throw new ApiProblem(400, "invalid_request", "Connection type cannot change");
    return mutate(p, "connection.update", id, input, async () => {
      const updated = await db.Connection.patch({ orgId: p.orgId, connectionId: id })
        .set({ name: input.name, settings: input.settings, agentId: input.agentId, updatedAt: nowIso() })
        .go({ response: "all_new" });
      return connectionDto(updated.data as ConnRow);
    });
  }

  async function deleteConnection(p: Principal, id: string) {
    return mutate(p, "connection.delete", id, undefined, async () => {
      await getConnectionRaw(p, id);
      const used = (await rawPipelines(p)).filter((x) => x.sourceConnectionId === id || x.destinationConnectionId === id);
      if (used.length) throw conflict(`Connection is used by pipeline(s): ${used.map((x) => x.pipelineId).join(", ")}`);
      await db.Connection.delete({ orgId: p.orgId, connectionId: id }).go();
      return { deleted: true };
    });
  }

  // ---------------------------------------------------------------- commands (async work done by the agent)
  async function enqueueCommand(p: Principal, agentId: string, cmd: NewCommand) {
    const commandId = newId("cmd");
    await db.Command.create({
      agentId,
      commandId,
      orgId: p.orgId,
      at: nowIso(),
      type: cmd.type,
      payload: cmd,
      status: "pending",
      ttl: epochSeconds(clock.now()) + 7 * DAY,
    }).go();
    return commandId;
  }

  async function getCommand(p: Principal, commandId: string) {
    const c = (await db.Command.query.byId({ commandId }).go()).data[0];
    if (!c || c.orgId !== p.orgId) throw notFound("Command");
    return { commandId: c.commandId, type: c.type, status: c.status, at: c.at, completedAt: c.completedAt, result: c.result };
  }

  async function testConnection(p: Principal, id: string) {
    return mutate(p, "connection.test", id, undefined, async () => {
      const c = await getConnectionRaw(p, id);
      const commandId = await enqueueCommand(p, c.agentId, { type: "test_connection", connectionId: id });
      return { commandId, status: "pending" as const, message: "The agent runs the test on its next sync (within ~15 s)." };
    });
  }

  /** Source tables: served from the agent's last listing; `refresh` asks the agent for a new one. */
  async function listSourceTables(p: Principal, id: string, refresh = false) {
    const c = await getConnectionRaw(p, id);
    if (!isSourceType(c.type as ConnectionType)) throw new ApiProblem(400, "invalid_request", "Not a source connection");
    let commandId: string | undefined;
    if (refresh || !c.tables) {
      commandId = await enqueueCommand(p, c.agentId, { type: "list_tables", connectionId: id });
    }
    return { tables: c.tables ?? [], listedAt: c.tablesAt, refreshCommandId: commandId };
  }

  async function sourcePrerequisites(p: Principal, id: string, recheck = false) {
    const c = await getConnectionRaw(p, id);
    if (!isSourceType(c.type as ConnectionType)) throw new ApiProblem(400, "invalid_request", "Not a source connection");
    const tables = [...new Set((await rawPipelines(p)).filter((x) => x.sourceConnectionId === id).flatMap((x) => (x.tables as TableSelection[]).map((t) => t.table)))];
    let commandId: string | undefined;
    if (recheck) commandId = await enqueueCommand(p, c.agentId, { type: "check_prerequisites", connectionId: id });
    return {
      sql: prerequisiteSql(c.type as "postgres_source" | "mysql_source", c.settings, tables),
      lastCheck: c.prerequisites ?? null,
      recheckCommandId: commandId,
    };
  }

  // ---------------------------------------------------------------- pipelines
  async function rawPipelines(p: Principal) {
    return (await db.Pipeline.query.primary({ orgId: p.orgId }).go({ pages: "all" })).data;
  }

  type PipeRow = Awaited<ReturnType<typeof rawPipelines>>[number];
  const pipelineDto = (x: PipeRow): Pipeline => ({
    id: x.pipelineId,
    name: x.name,
    agentId: x.agentId,
    sourceConnectionId: x.sourceConnectionId,
    destinationConnectionId: x.destinationConnectionId,
    tables: x.tables as TableSelection[],
    options: x.options,
    desiredState: x.desiredState,
    status: x.status as PipelineStatus,
    ...(x.statusMessage ? { statusMessage: x.statusMessage } : {}),
    configVersion: x.configVersion,
    createdAt: x.createdAt,
    updatedAt: x.updatedAt,
  });

  async function getPipelineRaw(p: Principal, pipelineId: string) {
    const x = (await db.Pipeline.get({ orgId: p.orgId, pipelineId }).go()).data;
    if (!x) throw notFound("Pipeline");
    return x;
  }

  async function listPipelines(p: Principal) {
    return (await rawPipelines(p)).map(pipelineDto);
  }

  async function getPipeline(p: Principal, id: string) {
    return pipelineDto(await getPipelineRaw(p, id));
  }

  async function validatePipelineConnections(p: Principal, input: { sourceConnectionId: string; destinationConnectionId: string }) {
    const src = await getConnectionRaw(p, input.sourceConnectionId);
    const dst = await getConnectionRaw(p, input.destinationConnectionId);
    if (!isSourceType(src.type as ConnectionType)) throw new ApiProblem(400, "invalid_request", "sourceConnectionId is not a source connection");
    if (!isDestinationType(dst.type as ConnectionType)) throw new ApiProblem(400, "invalid_request", "destinationConnectionId is not a destination connection");
    if (src.agentId !== dst.agentId) throw new ApiProblem(400, "invalid_request", "Source and destination must be reachable from the same agent");
    return src.agentId;
  }

  /** Pipelines are always created as drafts; starting is a separate, explicit action. */
  async function createPipeline(p: Principal, raw: unknown) {
    const input = parse(PipelineInput, raw);
    return mutate(p, "pipeline.create", undefined, input, async () => {
      const agentId = await validatePipelineConnections(p, input);
      const at = nowIso();
      const row = {
        orgId: p.orgId,
        pipelineId: newId("pipe"),
        name: input.name,
        sourceConnectionId: input.sourceConnectionId,
        destinationConnectionId: input.destinationConnectionId,
        agentId,
        tables: dedupeTables(input.tables),
        options: input.options,
        desiredState: "draft" as const,
        status: "draft",
        configVersion: 1,
        createdAt: at,
        updatedAt: at,
      };
      await db.Pipeline.create(row).go();
      return pipelineDto(row as PipeRow);
    });
  }

  async function updatePipeline(p: Principal, id: string, raw: unknown) {
    const existing = await getPipelineRaw(p, id);
    if (existing.desiredState !== "draft") throw conflict("Only draft pipelines can be edited. Use add_tables on a running pipeline.");
    const input = parse(PipelineInput, { ...pipelineDto(existing), ...(raw as object) });
    return mutate(p, "pipeline.update", id, input, async () => {
      const agentId = await validatePipelineConnections(p, input);
      const r = await db.Pipeline.patch({ orgId: p.orgId, pipelineId: id })
        .set({ ...input, tables: dedupeTables(input.tables), agentId, configVersion: existing.configVersion + 1, updatedAt: nowIso() })
        .go({ response: "all_new" });
      return pipelineDto(r.data as PipeRow);
    });
  }

  async function setDesiredState(p: Principal, id: string, action: string, allowedFrom: PipeRow["desiredState"][], to: "running" | "paused") {
    return mutate(p, action, id, undefined, async () => {
      const x = await getPipelineRaw(p, id);
      if (!allowedFrom.includes(x.desiredState)) throw conflict(`Pipeline is ${x.desiredState}; cannot ${action.split(".")[1]}`);
      const status = to === "paused" ? "paused" : x.status === "draft" || x.status === "paused" ? "starting" : x.status;
      const r = await db.Pipeline.patch({ orgId: p.orgId, pipelineId: id })
        .set({ desiredState: to, status, configVersion: x.configVersion + 1, updatedAt: nowIso() })
        .go({ response: "all_new" });
      return pipelineDto(r.data as PipeRow);
    });
  }

  const startPipeline = (p: Principal, id: string) => setDesiredState(p, id, "pipeline.start", ["draft"], "running");
  const pausePipeline = (p: Principal, id: string) => setDesiredState(p, id, "pipeline.pause", ["running"], "paused");
  const resumePipeline = (p: Principal, id: string) => setDesiredState(p, id, "pipeline.resume", ["paused"], "running");

  async function deletePipeline(p: Principal, id: string) {
    return mutate(p, "pipeline.delete", id, undefined, async () => {
      const x = await getPipelineRaw(p, id);
      if (x.desiredState === "running") throw conflict("Pause the pipeline before deleting it.");
      await db.Pipeline.delete({ orgId: p.orgId, pipelineId: id }).go();
      return { deleted: true };
    });
  }

  async function addTables(p: Principal, id: string, tables: TableSelection[]) {
    return mutate(p, "pipeline.add_tables", id, { tables }, async () => {
      const x = await getPipelineRaw(p, id);
      const current = x.tables as TableSelection[];
      const existing = new Set(current.map((t) => t.table));
      const added = tables.filter((t) => !existing.has(t.table));
      if (!added.length) return { pipeline: pipelineDto(x), added: [] as string[] };
      const r = await db.Pipeline.patch({ orgId: p.orgId, pipelineId: id })
        .set({ tables: [...current, ...dedupeTables(added)], configVersion: x.configVersion + 1, updatedAt: nowIso() })
        .go({ response: "all_new" });
      return { pipeline: pipelineDto(r.data as PipeRow), added: added.map((t) => t.table) };
    });
  }

  async function resyncTable(p: Principal, id: string, table: string) {
    return mutate(p, "pipeline.resync_table", id, { table }, async () => {
      const x = await getPipelineRaw(p, id);
      if (!(x.tables as TableSelection[]).some((t) => t.table === table)) throw notFound(`Table ${table} in pipeline`);
      if (x.desiredState === "draft") throw conflict("Start the pipeline before re-syncing a table.");
      const commandId = await enqueueCommand(p, x.agentId, { type: "resync_table", pipelineId: id, table });
      await db.TableState.put({ pipelineId: id, table, phase: "resyncing", snapshotRowsDone: 0, updatedAt: nowIso() }).go();
      return { commandId, table, status: "resyncing" as const };
    });
  }

  async function pipelineStatus(p: Principal, id: string) {
    const x = await getPipelineRaw(p, id);
    const [tables, metrics, errors, agent] = await Promise.all([
      db.TableState.query.primary({ pipelineId: id }).go({ pages: "all" }),
      db.Metric.query.primary({ pipelineId: id }).go({ order: "desc", limit: 1 }),
      db.ApplyError.query.primary({ pipelineId: id }).go({ order: "desc", limit: 5 }),
      db.Agent.get({ orgId: p.orgId, agentId: x.agentId }).go(),
    ]);
    const latest = metrics.data[0];
    return {
      pipeline: pipelineDto(x),
      agent: agent.data ? agentDto(agent.data) : null,
      lagSeconds: latest?.lagSeconds ?? null,
      rowsPerMinute: latest?.rowsPerMinute ?? null,
      metricsAt: latest?.at ?? null,
      tables: tables.data.map(({ pipelineId: _p, ...t }) => t),
      recentErrors: errors.data.map(({ pipelineId: _p, ttl: _t, ...e }) => e),
    };
  }

  async function pipelineMetrics(p: Principal, id: string, sinceIso?: string) {
    await getPipelineRaw(p, id);
    const since = sinceIso ?? new Date(clock.now().getTime() - 3600_000).toISOString();
    const r = await db.Metric.query.primary({ pipelineId: id }).gte({ at: since }).go({ pages: "all" });
    return r.data.map(({ pipelineId: _p, ttl: _t, ...m }) => m);
  }

  async function pipelineErrors(p: Principal, id: string, limit = 50) {
    await getPipelineRaw(p, id);
    const r = await db.ApplyError.query.primary({ pipelineId: id }).go({ order: "desc", limit: Math.min(limit, 200) });
    return r.data.map(({ pipelineId: _p, ttl: _t, ...e }) => e);
  }

  async function runValidation(p: Principal, id: string, tables?: string[]) {
    return mutate(p, "pipeline.run_validation", id, { tables }, async () => {
      const x = await getPipelineRaw(p, id);
      if (x.desiredState === "draft") throw conflict("Start the pipeline before validating it.");
      const commandId = await enqueueCommand(p, x.agentId, { type: "run_validation", pipelineId: id, ...(tables ? { tables } : {}) });
      const validationId = newId("val");
      await db.Validation.create({ pipelineId: id, validationId, at: nowIso(), status: "pending", commandId }).go();
      return { validationId, commandId, status: "pending" as const };
    });
  }

  async function getValidationReport(p: Principal, id: string, validationId?: string): Promise<ValidationReport | null> {
    await getPipelineRaw(p, id);
    const v = validationId
      ? (await db.Validation.query.byId({ validationId }).go()).data[0]
      : (await db.Validation.query.primary({ pipelineId: id }).go({ order: "desc", limit: 1 })).data[0];
    if (!v || v.pipelineId !== id) return null;
    return {
      validationId: v.validationId,
      pipelineId: v.pipelineId,
      at: v.at,
      status: v.status,
      ...(v.tables ? { tables: v.tables } : {}),
      ...(v.message ? { message: v.message } : {}),
      ...(v.completedAt ? { completedAt: v.completedAt } : {}),
    };
  }

  async function listAudit(p: Principal, opts: { limit?: number; cursor?: string } = {}) {
    const r = await db.Audit.query.primary({ orgId: p.orgId }).go({ order: "desc", limit: Math.min(opts.limit ?? 100, 500), cursor: opts.cursor ?? null });
    return {
      entries: r.data.map(({ orgId: _o, ttl: _t, args: _a, ...e }) => e),
      cursor: r.cursor,
    };
  }

  // ---------------------------------------------------------------- agent sync
  async function agentSync(agent: Principal, raw: unknown): Promise<AgentSyncResponse> {
    if (agent.kind !== "agent") throw forbidden("Agent token required");
    const req = parse(AgentSyncRequest, raw);
    const now = clock.now();
    const at = now.toISOString();
    const ttl30 = epochSeconds(now) + 30 * DAY;
    const agentId = agent.actorId;

    await db.Agent.patch({ orgId: agent.orgId, agentId }).set({ lastHeartbeatAt: at, version: req.agentVersion }).go();

    const pipelines = (await rawPipelines(agent)).filter((x) => x.agentId === agentId);
    const owned = new Map(pipelines.map((x) => [x.pipelineId, x]));

    for (const ps of req.pipelines) {
      const x = owned.get(ps.pipelineId);
      if (!x) continue; // never let an agent write state for a pipeline it does not own
      // Only accept observed status for the current config, and never override a paused desired state.
      if (ps.configVersion === x.configVersion && x.status !== ps.status) {
        await db.Pipeline.patch({ orgId: agent.orgId, pipelineId: x.pipelineId }).set({ status: ps.status }).go();
      }
      for (const t of ps.tables) {
        await db.TableState.put({ ...t, pipelineId: ps.pipelineId, updatedAt: at }).go();
      }
    }
    for (const m of req.metrics) {
      if (!owned.has(m.pipelineId)) continue;
      await db.Metric.put({ ...m, ttl: ttl30 }).go();
    }
    for (const e of req.errors) {
      if (!owned.has(e.pipelineId)) continue;
      await db.ApplyError.put({ pipelineId: e.pipelineId, errorId: e.id, at: e.at, table: e.table, kind: e.kind, message: e.message, ttl: ttl30 }).go();
    }
    for (const r of req.commandResults) await completeCommand(agent, r);

    // Pending commands -> sent.
    const pending = (await db.Command.query.primary({ agentId }).go({ pages: "all" })).data.filter((c) => c.status === "pending");
    for (const c of pending) await db.Command.patch({ agentId, at: c.at, commandId: c.commandId }).set({ status: "sent" }).go();

    const active = pipelines.filter((x) => x.desiredState !== "draft");
    const connIds = new Set(active.flatMap((x) => [x.sourceConnectionId, x.destinationConnectionId]));
    for (const c of pending) {
      const cid = (c.payload as { connectionId?: string }).connectionId;
      if (cid) connIds.add(cid);
    }
    const conns = (await db.Connection.query.primary({ orgId: agent.orgId }).go({ pages: "all" })).data.filter(
      (c) => connIds.has(c.connectionId) && c.agentId === agentId,
    );
    return {
      agentId,
      serverTime: at,
      syncIntervalSeconds: 15,
      pipelines: active.map(pipelineDto),
      connections: conns.map(connectionDto),
      commands: pending.map((c) => ({ ...(c.payload as object), id: c.commandId }) as AgentCommand),
    };
  }

  async function completeCommand(agent: Principal, r: AgentSyncRequest["commandResults"][number]) {
    const c = (await db.Command.query.byId({ commandId: r.commandId }).go()).data[0];
    if (!c || c.agentId !== agent.actorId || c.status === "done" || c.status === "failed") return;
    const at = nowIso();
    await db.Command.patch({ agentId: c.agentId, at: c.at, commandId: c.commandId })
      .set({ status: r.ok ? "done" : "failed", result: { ok: r.ok, message: r.message, data: r.data }, completedAt: at })
      .go();
    const payload = c.payload as AgentCommand;
    const system: Principal = { ...agent, channel: "agent" };
    switch (payload.type) {
      case "test_connection":
        await db.Connection.patch({ orgId: c.orgId, connectionId: payload.connectionId }).set({ lastTest: { ok: r.ok, at, message: r.message } }).go().catch(() => {});
        break;
      case "list_tables":
        if (r.ok) await db.Connection.patch({ orgId: c.orgId, connectionId: payload.connectionId }).set({ tables: r.data?.tables ?? [], tablesAt: at }).go().catch(() => {});
        break;
      case "check_prerequisites":
        await db.Connection.patch({ orgId: c.orgId, connectionId: payload.connectionId })
          .set({ prerequisites: { ok: r.ok, at, checks: r.data?.checks ?? [], message: r.message } })
          .go()
          .catch(() => {});
        break;
      case "run_validation": {
        const v = (await db.Validation.query.primary({ pipelineId: payload.pipelineId }).go({ pages: "all" })).data.find((x) => x.commandId === c.commandId);
        if (v) {
          await db.Validation.patch({ pipelineId: v.pipelineId, at: v.at, validationId: v.validationId })
            .set({ status: r.ok ? "done" : "failed", tables: r.data?.tables ?? [], message: r.message, completedAt: at })
            .go();
        }
        break;
      }
      default:
        break;
    }
    await audit(system, `agent.${payload.type}`, r.ok ? "ok" : "error", { target: "pipelineId" in payload ? payload.pipelineId : payload.connectionId, message: r.message });
  }

  return {
    audit,
    devLogin,
    me,
    principalFromApiToken,
    principalFromAgentToken,
    principalFromSession,
    listTokens,
    createToken,
    revokeToken,
    listAgents,
    createAgent,
    deleteAgent,
    getAgent: async (p: Principal, id: string) => agentDto(await getAgentRaw(p, id)),
    listConnections,
    getConnection,
    createConnection,
    updateConnection,
    deleteConnection,
    testConnection,
    listSourceTables,
    sourcePrerequisites,
    getCommand,
    listPipelines,
    getPipeline,
    createPipeline,
    updatePipeline,
    startPipeline,
    pausePipeline,
    resumePipeline,
    deletePipeline,
    addTables,
    resyncTable,
    pipelineStatus,
    pipelineMetrics,
    pipelineErrors,
    runValidation,
    getValidationReport,
    listAudit,
    agentSync,
  };
}

function dedupeTables(tables: TableSelection[]): TableSelection[] {
  const seen = new Map<string, TableSelection>();
  for (const t of tables) seen.set(t.table, t);
  return [...seen.values()];
}

export type Services = ReturnType<typeof createServices>;
