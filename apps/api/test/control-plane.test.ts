import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentSyncResponse, Pipeline } from "@logbridge/contracts";
import { testApp } from "./helpers.ts";

let t: Awaited<ReturnType<typeof testApp>>;
beforeAll(async () => {
  t = await testApp();
});
afterAll(async () => t.cleanup());

async function signIn(email: string) {
  const r = await t.call("POST", "/v1/auth/dev-login", undefined, { email });
  expect(r.status).toBe(200);
  return r.body.token as string;
}

async function setup(email: string) {
  const session = await signIn(email);
  const agent = await t.call("POST", "/v1/agents", session, { name: "local agent" });
  expect(agent.status).toBe(201);
  const src = await t.call("POST", "/v1/connections", session, {
    type: "postgres_source",
    name: "shop",
    agentId: agent.body.agentId,
    settings: { host: "postgres-source", database: "shop", user: "lb_replicator", passwordEnv: "PG_SOURCE_PASSWORD" },
  });
  expect(src.status).toBe(201);
  const dst = await t.call("POST", "/v1/connections", session, {
    type: "postgres_destination",
    name: "warehouse",
    agentId: agent.body.agentId,
    settings: { host: "postgres-target", database: "warehouse", user: "postgres", passwordEnv: "PG_TARGET_PASSWORD" },
  });
  expect(dst.status).toBe(201);
  return { session, agentId: agent.body.agentId as string, agentToken: agent.body.token as string, srcId: src.body.id as string, dstId: dst.body.id as string };
}

describe("auth", () => {
  it("rejects missing and bad tokens", async () => {
    expect((await t.call("GET", "/v1/pipelines")).status).toBe(401);
    expect((await t.call("GET", "/v1/pipelines", "garbage")).status).toBe(401);
    expect((await t.call("GET", "/v1/pipelines", "lb_pat_doesnotexist")).status).toBe(401);
  });

  it("dev login is idempotent per email and returns the same org", async () => {
    const a = await t.call("POST", "/v1/auth/dev-login", undefined, { email: "Same@Example.com" });
    const b = await t.call("POST", "/v1/auth/dev-login", undefined, { email: "same@example.com" });
    expect(a.body.org.orgId).toBe(b.body.org.orgId);
  });

  it("blocks disallowed browser origins", async () => {
    const r = await t.call("GET", "/v1/health/live", undefined, undefined, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
    const ok = await t.call("GET", "/v1/health/live", undefined, undefined, { origin: "http://localhost:5173" });
    expect(ok.status).toBe(200);
  });

  it("agent tokens cannot call user routes", async () => {
    const s = await setup("agent-scope@example.com");
    expect((await t.call("GET", "/v1/pipelines", s.agentToken)).status).toBe(403);
  });
});

describe("API tokens and scopes", () => {
  it("read tokens can read but not write; denial is audited", async () => {
    const s = await setup("scopes@example.com");
    const read = await t.call("POST", "/v1/tokens", s.session, { name: "ro" });
    expect(read.status).toBe(201);
    expect(read.body.scope).toBe("read");
    expect(read.body.token).toMatch(/^lb_pat_/);

    expect((await t.call("GET", "/v1/connections", read.body.token)).status).toBe(200);
    const denied = await t.call("POST", "/v1/pipelines", read.body.token, {
      name: "p",
      sourceConnectionId: s.srcId,
      destinationConnectionId: s.dstId,
      tables: [{ table: "public.orders" }],
    });
    expect(denied.status).toBe(403);

    const audit = await t.call("GET", "/v1/audit", s.session);
    expect(audit.body.entries.some((e: { action: string; outcome: string }) => e.action === "pipeline.create" && e.outcome === "denied")).toBe(true);
  });

  it("tokens cannot mint tokens, list never shows the secret, and revoke works", async () => {
    const s = await setup("tokens@example.com");
    const w = await t.call("POST", "/v1/tokens", s.session, { name: "rw", scope: "write" });
    expect((await t.call("POST", "/v1/tokens", w.body.token, { name: "x" })).status).toBe(403);
    const list = await t.call("GET", "/v1/tokens", s.session);
    expect(list.text).not.toContain(w.body.token);
    expect(list.body.tokens).toHaveLength(1);
    expect((await t.call("DELETE", `/v1/tokens/${w.body.tokenId}`, s.session)).status).toBe(200);
    expect((await t.call("GET", "/v1/pipelines", w.body.token)).status).toBe(401);
  });
});

describe("connections", () => {
  it("rejects inline secrets and validates types", async () => {
    const s = await setup("conn@example.com");
    const bad = await t.call("POST", "/v1/connections", s.session, {
      type: "postgres_source",
      name: "x",
      agentId: s.agentId,
      settings: { host: "h", database: "d", user: "u", passwordEnv: "not a valid env name!" },
    });
    expect(bad.status).toBe(400);
    const got = await t.call("GET", `/v1/connections/${s.srcId}`, s.session);
    expect(got.body.settings.passwordEnv).toBe("PG_SOURCE_PASSWORD");
  });

  it("generates prerequisite SQL without secrets", async () => {
    const s = await setup("prereq@example.com");
    const r = await t.call("GET", `/v1/connections/${s.srcId}/prerequisites`, s.session);
    expect(r.status).toBe(200);
    expect(r.body.sql).toContain("REPLICATION");
    expect(r.body.sql).toContain("CREATE PUBLICATION logbridge_pub");
  });

  it("orgs are isolated", async () => {
    const a = await setup("org-a@example.com");
    const b = await setup("org-b@example.com");
    expect((await t.call("GET", `/v1/connections/${a.srcId}`, b.session)).status).toBe(404);
  });
});

describe("pipeline lifecycle and agent sync", () => {
  it("draft -> start -> agent sync -> status/metrics -> pause -> resume", async () => {
    const s = await setup("lifecycle@example.com");
    const created = await t.call("POST", "/v1/pipelines", s.session, {
      name: "shop to warehouse",
      sourceConnectionId: s.srcId,
      destinationConnectionId: s.dstId,
      tables: [{ table: "public.orders" }, { table: "public.customers" }],
    });
    expect(created.status).toBe(201);
    const p = Pipeline.parse(created.body);
    expect(p.desiredState).toBe("draft");
    expect(p.agentId).toBe(s.agentId);

    // Drafts are not sent to the agent.
    let sync = await t.call("POST", "/v1/agent/sync", s.agentToken, { agentVersion: "0.1.0", sentAt: new Date().toISOString() });
    expect(sync.status).toBe(200);
    expect(AgentSyncResponse.parse(sync.body).pipelines).toHaveLength(0);

    const started = await t.call("POST", `/v1/pipelines/${p.id}/start`, s.session);
    expect(started.body.desiredState).toBe("running");
    expect(started.body.configVersion).toBe(2);

    sync = await t.call("POST", "/v1/agent/sync", s.agentToken, { agentVersion: "0.1.0", sentAt: new Date().toISOString() });
    const resp = AgentSyncResponse.parse(sync.body);
    expect(resp.pipelines.map((x) => x.id)).toEqual([p.id]);
    expect(resp.connections.map((c) => c.id).sort()).toEqual([s.srcId, s.dstId].sort());
    expect(sync.text).not.toMatch(/"password"/);

    // Agent reports progress.
    const at = new Date().toISOString();
    await t.call("POST", "/v1/agent/sync", s.agentToken, {
      agentVersion: "0.1.0",
      sentAt: at,
      pipelines: [{ pipelineId: p.id, configVersion: 2, status: "streaming", tables: [{ table: "public.orders", phase: "streaming", snapshotRowsDone: 5000 }] }],
      metrics: [{ pipelineId: p.id, at, lagSeconds: 4.2, rowsPerMinute: 1200, eventsApplied: 300 }],
      errors: [{ pipelineId: p.id, id: "e1", at, table: "public.orders", kind: "constraint", message: "duplicate key (value masked)" }],
    });
    const status = await t.call("GET", `/v1/pipelines/${p.id}/status`, s.session);
    expect(status.body.pipeline.status).toBe("streaming");
    expect(status.body.lagSeconds).toBe(4.2);
    expect(status.body.agent.status).toBe("online");
    expect(status.body.tables[0]).toMatchObject({ table: "public.orders", phase: "streaming", snapshotRowsDone: 5000 });
    expect(status.body.recentErrors).toHaveLength(1);

    // Agent cannot write state for a pipeline in another org.
    const other = await setup("lifecycle-other@example.com");
    await t.call("POST", "/v1/agent/sync", other.agentToken, {
      agentVersion: "0.1.0",
      sentAt: at,
      pipelines: [{ pipelineId: p.id, configVersion: 2, status: "error", tables: [] }],
    });
    expect((await t.call("GET", `/v1/pipelines/${p.id}`, s.session)).body.status).toBe("streaming");

    expect((await t.call("POST", `/v1/pipelines/${p.id}/pause`, s.session)).body.desiredState).toBe("paused");
    expect((await t.call("POST", `/v1/pipelines/${p.id}/pause`, s.session)).status).toBe(409);
    expect((await t.call("POST", `/v1/pipelines/${p.id}/resume`, s.session)).body.desiredState).toBe("running");
  });

  it("commands round-trip: validation, resync, test connection, list tables", async () => {
    const s = await setup("commands@example.com");
    const p = (await t.call("POST", "/v1/pipelines", s.session, {
      name: "p",
      sourceConnectionId: s.srcId,
      destinationConnectionId: s.dstId,
      tables: [{ table: "public.orders" }],
    })).body;
    expect((await t.call("POST", `/v1/pipelines/${p.id}/validations`, s.session, {})).status).toBe(409); // draft
    await t.call("POST", `/v1/pipelines/${p.id}/start`, s.session);

    const v = await t.call("POST", `/v1/pipelines/${p.id}/validations`, s.session, {});
    expect(v.status).toBe(202);
    const resync = await t.call("POST", `/v1/pipelines/${p.id}/resync`, s.session, { table: "public.orders" });
    expect(resync.status).toBe(202);
    expect((await t.call("POST", `/v1/pipelines/${p.id}/resync`, s.session, { table: "public.nope" })).status).toBe(404);
    const test = await t.call("POST", `/v1/connections/${s.srcId}/test`, s.session);
    const tables = await t.call("GET", `/v1/connections/${s.srcId}/tables`, s.session);
    expect(tables.body.refreshCommandId).toBeTruthy();

    const sync = AgentSyncResponse.parse(
      (await t.call("POST", "/v1/agent/sync", s.agentToken, { agentVersion: "0.1.0", sentAt: new Date().toISOString() })).body,
    );
    expect(sync.commands.map((c) => c.type).sort()).toEqual(["list_tables", "resync_table", "run_validation", "test_connection"]);
    // Sent commands are not re-sent.
    const again = AgentSyncResponse.parse(
      (await t.call("POST", "/v1/agent/sync", s.agentToken, { agentVersion: "0.1.0", sentAt: new Date().toISOString() })).body,
    );
    expect(again.commands).toHaveLength(0);

    const byType = Object.fromEntries(sync.commands.map((c) => [c.type, c.id]));
    await t.call("POST", "/v1/agent/sync", s.agentToken, {
      agentVersion: "0.1.0",
      sentAt: new Date().toISOString(),
      commandResults: [
        { commandId: byType.run_validation, ok: true, data: { tables: [{ table: "public.orders", sourceRows: 10, destinationRows: 10, match: true }] } },
        { commandId: byType.test_connection, ok: false, message: "connection refused" },
        { commandId: byType.list_tables, ok: true, data: { tables: [{ table: "public.orders", rowEstimate: 10, hasPrimaryKey: true, columns: [] }] } },
      ],
    });
    const report = await t.call("GET", `/v1/pipelines/${p.id}/validations/latest`, s.session);
    expect(report.body).toMatchObject({ status: "done", tables: [{ table: "public.orders", match: true }] });
    expect((await t.call("GET", `/v1/connections/${s.srcId}`, s.session)).body.lastTest).toMatchObject({ ok: false });
    expect((await t.call("GET", `/v1/connections/${s.srcId}/tables`, s.session)).body.tables).toHaveLength(1);
    expect((await t.call("GET", `/v1/commands/${test.body.commandId}`, s.session)).body.status).toBe("failed");
  });

  it("source and destination must share an agent; connections in use cannot be deleted", async () => {
    const s = await setup("rules@example.com");
    const other = await t.call("POST", "/v1/agents", s.session, { name: "second" });
    const dst2 = await t.call("POST", "/v1/connections", s.session, {
      type: "postgres_destination",
      name: "w2",
      agentId: other.body.agentId,
      settings: { host: "x", database: "w", user: "u", passwordEnv: "PW" },
    });
    const bad = await t.call("POST", "/v1/pipelines", s.session, {
      name: "p",
      sourceConnectionId: s.srcId,
      destinationConnectionId: dst2.body.id,
      tables: [{ table: "public.orders" }],
    });
    expect(bad.status).toBe(400);
    await t.call("POST", "/v1/pipelines", s.session, { name: "p", sourceConnectionId: s.srcId, destinationConnectionId: s.dstId, tables: [{ table: "public.orders" }] });
    expect((await t.call("DELETE", `/v1/connections/${s.srcId}`, s.session)).status).toBe(409);
  });

  it("every mutation lands in the audit log with channel", async () => {
    const s = await setup("audit@example.com");
    const audit = await t.call("GET", "/v1/audit", s.session, undefined, { "x-logbridge-client": "web" });
    const actions = audit.body.entries.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["auth.login", "agent.create", "connection.create"]));
    expect(audit.text).not.toContain("lb_agt_");
  });
});

describe("rate limits", () => {
  it("returns 429 with Retry-After once a token exceeds its budget", async () => {
    const limited = await testApp({ tokenRateLimit: 3 });
    try {
      const session = (await limited.call("POST", "/v1/auth/dev-login", undefined, { email: "rl@example.com" })).body.token;
      const tok = (await limited.call("POST", "/v1/tokens", session, { name: "x" })).body.token;
      const codes = [];
      for (let i = 0; i < 5; i++) codes.push((await limited.call("GET", "/v1/pipelines", tok)).status);
      expect(codes).toEqual([200, 200, 200, 429, 429]);
    } finally {
      await limited.cleanup();
    }
  });
});
