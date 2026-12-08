import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { session } from "@/lib/api";
import { mockApi, renderApp } from "./render";

const now = new Date().toISOString();
const agent = { id: "agt_abcdefgh1234", name: "local", status: "online", version: "0.1.0", lastHeartbeatAt: now, createdAt: now };
const me = { principal: { kind: "user", actorId: "usr_1", actorName: "dev@example.com", scope: "write" }, org: { orgId: "org_1", name: "example.com", plan: "free" } };
const pipeline = {
  id: "pipe_abcdefgh1234", name: "shop-to-wh", agentId: agent.id,
  sourceConnectionId: "conn_src12345678", destinationConnectionId: "conn_dst12345678",
  tables: [{ table: "public.orders" }, { table: "public.customers", excludeColumns: ["email"] }],
  options: { batchIntervalSeconds: 30, maxEventsPerBatch: 50000, deleteMode: "hard", changeHistory: false, createMissingTables: true, snapshotMode: "initial" },
  desiredState: "running", status: "streaming", configVersion: 3, createdAt: now, updatedAt: now,
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("app", () => {
  it("redirects to sign-in without a session, then signs in", async () => {
    mockApi((m, p) => {
      if (m === "POST" && p === "/auth/dev-login") return { body: { token: "sess_new", user: { email: "a@b.co" }, org: { name: "b.co" } } };
      if (p === "/me") return { body: me };
      if (p === "/pipelines") return { body: { pipelines: [] } };
      if (p === "/connections") return { body: { connections: [] } };
    });
    const { router } = await renderApp("/pipelines");
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    await userEvent.type(screen.getByLabelText("Work email"), "a@b.co");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pipelines"));
    expect(session.get()).toBe("sess_new");
    expect(await screen.findByText("No pipelines yet")).toBeInTheDocument();
  });

  it("new connection: rejects a secret value in an env-var field without calling the API", async () => {
    session.set("s");
    const calls = mockApi((m, p, body) => {
      if (p === "/me") return { body: me };
      if (p === "/agents") return { body: { agents: [agent] } };
      if (m === "POST" && p === "/connections") return { status: 201, body: { ...(body as object), id: "conn_new12345678", createdAt: now, updatedAt: now } };
      if (p === "/connections/conn_new12345678") return { body: { id: "conn_new12345678", type: "postgres_source", name: "shop", agentId: agent.id, settings: {}, createdAt: now, updatedAt: now } };
      if (p.startsWith("/connections/conn_new12345678/")) return { body: { sql: "-- sql", lastCheck: null, tables: [] } };
    });
    await renderApp("/connections/new");
    await screen.findByRole("option", { name: /local/ });
    await userEvent.type(screen.getByLabelText("Name"), "shop");
    await userEvent.type(screen.getByLabelText("Host"), "postgres-source");
    await userEvent.type(screen.getByLabelText("Database"), "shop");
    await userEvent.type(screen.getByLabelText("User"), "lb_replicator");
    const pw = screen.getByLabelText("Password env var");
    await userEvent.clear(pw);
    await userEvent.type(pw, "s3cret-password");
    await userEvent.click(screen.getByRole("button", { name: "Create connection" }));
    expect(await screen.findByText(/environment variable name/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    await userEvent.clear(pw);
    await userEvent.type(pw, "PG_SOURCE_PASSWORD");
    await userEvent.click(screen.getByRole("button", { name: "Create connection" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/connections")).toBe(true));
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toMatchObject({ type: "postgres_source", agentId: agent.id, settings: { host: "postgres-source", port: 5432, passwordEnv: "PG_SOURCE_PASSWORD" } });
  });

  it("pipeline detail shows table state and re-sync needs an explicit confirmation", async () => {
    session.set("s");
    const calls = mockApi((m, p) => {
      if (p === "/me") return { body: me };
      if (p === "/connections") return { body: { connections: [] } };
      if (p === `/pipelines/${pipeline.id}/status`)
        return {
          body: {
            pipeline, agent, lagSeconds: 2.5, rowsPerMinute: 3000, metricsAt: now, recentErrors: [],
            tables: [
              { table: "public.orders", phase: "streaming", snapshotRowsDone: 17000, lastAppliedAt: now },
              { table: "public.customers", phase: "snapshotting", snapshotRowsDone: 500, snapshotRowsEstimate: 1000 },
            ],
          },
        };
      if (p.startsWith(`/pipelines/${pipeline.id}/metrics`)) return { body: { metrics: [] } };
      if (p === `/pipelines/${pipeline.id}/validations/latest`) return { status: 404, body: { error: { code: "not_found", message: "none" } } };
      if (m === "POST" && p === `/pipelines/${pipeline.id}/resync`) return { status: 202, body: { commandId: "cmd_1", table: "public.orders", status: "resyncing" } };
      if (p === "/commands/cmd_1") return { body: { commandId: "cmd_1", type: "resync_table", status: "pending", at: now } };
    });
    await renderApp(`/pipelines/${pipeline.id}`);
    expect(await screen.findByText("2.5 s")).toBeInTheDocument();
    expect(screen.getByText("3,000/min")).toBeInTheDocument();
    expect(screen.getByText("500 / 1,000 rows")).toBeInTheDocument();
    expect(screen.getByText("−1 cols")).toBeInTheDocument();

    const row = screen.getByText("public.orders").closest("tr")!;
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await userEvent.click(within(row).getByRole("button", { name: /Re-sync/ }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(calls.some((c) => c.path.endsWith("/resync"))).toBe(false);

    confirm.mockReturnValueOnce(true);
    await userEvent.click(within(row).getByRole("button", { name: /Re-sync/ }));
    await waitFor(() => expect(calls.find((c) => c.path.endsWith("/resync"))?.body).toEqual({ table: "public.orders" }));
    expect(await screen.findByText(/Waiting for the agent/)).toBeInTheDocument();
  });

  it("settings: a new token is shown once and fills the MCP setup snippet", async () => {
    session.set("s");
    const calls = mockApi((m, p, body) => {
      if (p === "/me") return { body: me };
      if (p === "/tokens" && m === "GET") return { body: { tokens: [] } };
      if (p === "/tokens" && m === "POST") return { status: 201, body: { tokenId: "tok_12345678", name: (body as { name: string }).name, scope: (body as { scope: string }).scope, prefix: "lb_pat_ab", createdAt: now, token: "lb_pat_secretvalue" } };
    });
    await renderApp("/settings");
    await userEvent.type(await screen.findByLabelText("Name"), "claude-code");
    await userEvent.click(screen.getByRole("button", { name: "Create token" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ name: "claude-code", scope: "read" }));
    expect(await screen.findByText(/not shown again/)).toBeInTheDocument();
    expect(screen.getByText(/claude mcp add --transport http logbridge/).textContent).toContain("Bearer lb_pat_secretvalue");
  });
});
