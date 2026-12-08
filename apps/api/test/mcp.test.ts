import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { mountMcp } from "../src/mcp/server.ts";
import { createLogger } from "../src/logger.ts";
import { testApp } from "./helpers.ts";

let t: Awaited<ReturnType<typeof testApp>>;
let clockOffsetMs = 0;
beforeAll(async () => {
  t = await testApp({
    clock: { now: () => new Date(Date.now() + clockOffsetMs) },
    mount: (app, limiter, ctx) => mountMcp(app, { services: ctx.services, limiter, log: silentLog, db: ctx.db, clock: { now: () => new Date(Date.now() + clockOffsetMs) } }),
  });
});
afterAll(async () => t.cleanup());

const silentLog = createLogger("error", {}, () => {});

async function setup(email: string) {
  const session = (await t.call("POST", "/v1/auth/dev-login", undefined, { email })).body.token as string;
  const agent = await t.call("POST", "/v1/agents", session, { name: "agent" });
  const src = await t.call("POST", "/v1/connections", session, {
    type: "postgres_source", name: "shop", agentId: agent.body.agentId,
    settings: { host: "postgres-source", database: "shop", user: "lb_replicator", passwordEnv: "PG_SOURCE_PASSWORD" },
  });
  const dst = await t.call("POST", "/v1/connections", session, {
    type: "postgres_destination", name: "warehouse", agentId: agent.body.agentId,
    settings: { host: "postgres-target", database: "warehouse", user: "postgres", passwordEnv: "PG_TARGET_PASSWORD" },
  });
  const read = (await t.call("POST", "/v1/tokens", session, { name: "ro" })).body.token as string;
  const write = (await t.call("POST", "/v1/tokens", session, { name: "rw", scope: "write" })).body.token as string;
  return { session, agentToken: agent.body.token as string, srcId: src.body.id as string, dstId: dst.body.id as string, read, write };
}

async function connect(token: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: (url, init) => Promise.resolve(t.app.request(String(url), init as RequestInit)),
  });
  await client.connect(transport);
  return client;
}

const text = (r: { content?: unknown }) => ((r.content as { type: string; text: string }[])[0]?.text ?? "");
const json = (r: { content?: unknown }) => JSON.parse(text(r));

describe("MCP /mcp", () => {
  it("requires an API token and a valid origin", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    expect((await t.app.request("/mcp", { method: "POST", body, headers })).status).toBe(401);
    expect((await t.app.request("/mcp", { method: "POST", body, headers: { ...headers, authorization: "Bearer lb_pat_nope" } })).status).toBe(401);
    const s = await setup("mcp-origin@example.com");
    const evil = await t.app.request("/mcp", { method: "POST", body, headers: { ...headers, authorization: `Bearer ${s.read}`, origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
  });

  it("exposes the 16 tools, resources and prompts", async () => {
    const s = await setup("mcp-list@example.com");
    const c = await connect(s.read);
    const tools = (await c.listTools()).tools.map((x) => x.name).sort();
    expect(tools).toEqual([
      "add_tables", "check_source_prerequisites", "create_pipeline", "explain_pipeline_issue", "get_pipeline_status",
      "get_validation_report", "list_agents", "list_connections", "list_pipeline_errors", "list_pipelines",
      "list_source_tables", "pause_pipeline", "resume_pipeline", "resync_table", "run_validation", "start_pipeline",
    ]);
    const prompts = (await c.listPrompts()).prompts.map((x) => x.name).sort();
    expect(prompts).toEqual(["diagnose_pipeline", "setup_replication"]);
    const quick = await c.readResource({ uri: "logbridge://docs/quickstart" });
    expect(JSON.stringify(quick)).toContain("quickstart");
    await c.close();
  });

  it("read-only tokens can read but every write tool is refused and audited", async () => {
    const s = await setup("mcp-ro@example.com");
    const c = await connect(s.read);
    const conns = json(await c.callTool({ name: "list_connections", arguments: {} }));
    expect(conns.connections).toHaveLength(2);
    // Connection settings carry env var names only; nothing that looks like a password value.
    expect(JSON.stringify(conns)).not.toMatch(/"password"\s*:/);

    const denied = await c.callTool({
      name: "create_pipeline",
      arguments: { name: "p", sourceConnectionId: s.srcId, destinationConnectionId: s.dstId, tables: [{ table: "public.orders" }] },
    });
    expect(denied.isError).toBe(true);
    expect(text(denied)).toMatch(/read-only/);
    expect(json(await c.callTool({ name: "list_pipelines", arguments: {} })).pipelines).toHaveLength(0);
    await c.close();

    const audit = await t.call("GET", "/v1/audit", s.session);
    const mcp = (audit.body.entries as { action: string; channel: string; outcome: string }[]).filter((e) => e.channel === "mcp");
    expect(mcp.find((e) => e.action === "mcp.create_pipeline")?.outcome).toBe("denied");
    expect(mcp.find((e) => e.action === "mcp.list_connections")?.outcome).toBe("ok");
  });

  it("write tokens create and start a pipeline; resync_table needs a confirmation", async () => {
    const s = await setup("mcp-rw@example.com");
    const c = await connect(s.write);
    const created = json(await c.callTool({
      name: "create_pipeline",
      arguments: { name: "orders", sourceConnectionId: s.srcId, destinationConnectionId: s.dstId, tables: [{ table: "public.orders" }, { table: "public.customers" }] },
    }));
    expect(created.desiredState).toBe("draft");
    const id = created.id as string;

    const notStarted = await c.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.orders" } });
    expect(notStarted.isError).toBe(true);

    expect(json(await c.callTool({ name: "start_pipeline", arguments: { pipelineId: id } })).desiredState).toBe("running");

    const step1 = json(await c.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.orders" } }));
    expect(step1.confirmationRequired).toBe(true);
    expect(step1.summary).toContain("public.orders");
    // Nothing happened yet.
    const before = json(await c.callTool({ name: "get_pipeline_status", arguments: { pipelineId: id } }));
    expect(before.tables.find((x: { table: string }) => x.table === "public.orders")).toBeUndefined();

    const wrongTable = await c.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.customers", confirmationId: step1.confirmationId } });
    expect(wrongTable.isError).toBe(true);

    const step2 = json(await c.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.orders", confirmationId: step1.confirmationId } }));
    expect(step2.status).toBe("resyncing");
    const reused = await c.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.orders", confirmationId: step1.confirmationId } });
    expect(reused.isError).toBe(true);

    // The agent receives the command on its next sync.
    const sync = await t.call("POST", "/v1/agent/sync", s.agentToken, { agentVersion: "test", sentAt: new Date().toISOString() });
    expect(sync.body.commands.some((x: { type: string }) => x.type === "resync_table")).toBe(true);

    // Confirmations expire after 5 minutes.
    const step1b = json(await c.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.customers" } }));
    clockOffsetMs = 6 * 60_000;
    try {
      const expired = await c.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.customers", confirmationId: step1b.confirmationId } });
      expect(expired.isError).toBe(true);
      expect(text(expired)).toMatch(/expired/);
    } finally {
      clockOffsetMs = 0;
    }

    // Another token cannot use someone else's confirmation.
    const other = await connect((await t.call("POST", "/v1/tokens", s.session, { name: "rw2", scope: "write" })).body.token);
    const step1c = json(await c.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.customers" } }));
    const stolen = await other.callTool({ name: "resync_table", arguments: { pipelineId: id, table: "public.customers", confirmationId: step1c.confirmationId } });
    expect(stolen.isError).toBe(true);

    const res = await c.readResource({ uri: `logbridge://pipelines/${id}` });
    expect(JSON.stringify(res)).toContain("public.orders");
    const prompt = await c.getPrompt({ name: "diagnose_pipeline", arguments: { pipelineId: id } });
    expect(JSON.stringify(prompt)).toContain("explain_pipeline_issue");
    await c.close();
    await other.close();
  });

  it("explain_pipeline_issue reports an offline agent and recent masked errors", async () => {
    const s = await setup("mcp-explain@example.com");
    const session = s.session;
    const p = await t.call("POST", "/v1/pipelines", session, { name: "x", sourceConnectionId: s.srcId, destinationConnectionId: s.dstId, tables: [{ table: "public.orders" }] });
    await t.call("POST", `/v1/pipelines/${p.body.id}/start`, session);
    const c = await connect(s.read);
    const offline = json(await c.callTool({ name: "explain_pipeline_issue", arguments: { pipelineId: p.body.id } }));
    expect(offline.healthy).toBe(false);
    expect(offline.findings[0].severity).toBe("critical");
    expect(offline.findings[0].finding).toMatch(/pending|offline/);

    await t.call("POST", "/v1/agent/sync", s.agentToken, {
      agentVersion: "test",
      sentAt: new Date().toISOString(),
      errors: [{ pipelineId: p.body.id, id: "err_1", at: new Date().toISOString(), kind: "permission", message: "permission denied for table orders" }],
    });
    const withErr = json(await c.callTool({ name: "explain_pipeline_issue", arguments: { pipelineId: p.body.id } }));
    expect(withErr.findings.some((f: { finding: string }) => f.finding.includes("permission"))).toBe(true);
    await c.close();
  });
});
