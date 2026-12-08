import type {
  Agent, AgentCreated, ApiTokenInfo, AuditEntry, CommandStatus, Connection, Me, MetricPoint, Pipeline,
  PipelineStatusView, PrerequisitesView, SourceTablesView, ValidationReport, ApplyError,
} from "./types";

const TOKEN_KEY = "logbridge.session";

export class ApiRequestError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export const session = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

/**
 * Every UI action goes through the REST API (design rule: UI and MCP never bypass it). The
 * `x-logbridge-client: web` header makes the API audit these calls with channel "ui".
 */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { "x-logbridge-client": "web" };
  const token = session.get();
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/dev-login") {
      session.clear();
      onUnauthorized();
    }
    const e = json?.error ?? {};
    throw new ApiRequestError(res.status, e.code ?? "error", e.message ?? `${res.status} ${res.statusText}`, e.details);
  }
  return json as T;
}

const enc = encodeURIComponent;

export const api = {
  devLogin: (email: string) => request<{ token: string; user: { email: string }; org: { name: string } }>("POST", "/auth/dev-login", { email }),
  me: () => request<Me>("GET", "/me"),

  agents: () => request<{ agents: Agent[] }>("GET", "/agents").then((r) => r.agents),
  createAgent: (name: string) => request<AgentCreated>("POST", "/agents", { name }),
  deleteAgent: (id: string) => request("DELETE", `/agents/${enc(id)}`),

  connections: () => request<{ connections: Connection[] }>("GET", "/connections").then((r) => r.connections),
  connection: (id: string) => request<Connection>("GET", `/connections/${enc(id)}`),
  createConnection: (input: unknown) => request<Connection>("POST", "/connections", input),
  deleteConnection: (id: string) => request("DELETE", `/connections/${enc(id)}`),
  testConnection: (id: string) => request<{ commandId: string; status: string; message: string }>("POST", `/connections/${enc(id)}/test`),
  sourceTables: (id: string, refresh = false) => request<SourceTablesView>("GET", `/connections/${enc(id)}/tables${refresh ? "?refresh=true" : ""}`),
  prerequisites: (id: string, recheck = false) => request<PrerequisitesView>("GET", `/connections/${enc(id)}/prerequisites${recheck ? "?recheck=true" : ""}`),
  command: (id: string) => request<CommandStatus>("GET", `/commands/${enc(id)}`),

  pipelines: () => request<{ pipelines: Pipeline[] }>("GET", "/pipelines").then((r) => r.pipelines),
  pipeline: (id: string) => request<Pipeline>("GET", `/pipelines/${enc(id)}`),
  createPipeline: (input: unknown) => request<Pipeline>("POST", "/pipelines", input),
  deletePipeline: (id: string) => request("DELETE", `/pipelines/${enc(id)}`),
  startPipeline: (id: string) => request<Pipeline>("POST", `/pipelines/${enc(id)}/start`),
  pausePipeline: (id: string) => request<Pipeline>("POST", `/pipelines/${enc(id)}/pause`),
  resumePipeline: (id: string) => request<Pipeline>("POST", `/pipelines/${enc(id)}/resume`),
  addTables: (id: string, tables: string[]) => request<{ pipeline: Pipeline; added: string[] }>("POST", `/pipelines/${enc(id)}/tables`, { tables: tables.map((table) => ({ table })) }),
  resyncTable: (id: string, table: string) => request<{ commandId: string; table: string; status: string }>("POST", `/pipelines/${enc(id)}/resync`, { table }),
  pipelineStatus: (id: string) => request<PipelineStatusView>("GET", `/pipelines/${enc(id)}/status`),
  pipelineMetrics: (id: string, since?: string) =>
    request<{ metrics: Omit<MetricPoint, "pipelineId">[] }>("GET", `/pipelines/${enc(id)}/metrics${since ? `?since=${enc(since)}` : ""}`).then((r) => r.metrics),
  pipelineErrors: (id: string, limit = 50) =>
    request<{ errors: Omit<ApplyError, "pipelineId">[] }>("GET", `/pipelines/${enc(id)}/errors?limit=${limit}`).then((r) => r.errors),
  runValidation: (id: string) => request<{ validationId: string; commandId: string; status: string }>("POST", `/pipelines/${enc(id)}/validations`, {}),
  latestValidation: async (id: string) => {
    try {
      return await request<ValidationReport>("GET", `/pipelines/${enc(id)}/validations/latest`);
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) return null;
      throw e;
    }
  },

  audit: (limit = 100, cursor?: string) =>
    request<{ entries: AuditEntry[]; cursor: string | null }>("GET", `/audit?limit=${limit}${cursor ? `&cursor=${enc(cursor)}` : ""}`),

  tokens: () => request<{ tokens: ApiTokenInfo[] }>("GET", "/tokens").then((r) => r.tokens),
  createToken: (name: string, scope: "read" | "write") => request<ApiTokenInfo & { token: string }>("POST", "/tokens", { name, scope }),
  revokeToken: (id: string) => request("DELETE", `/tokens/${enc(id)}`),
};

/** Agent-side commands (test connection, list tables, ...) complete on the agent's next sync; poll until done. */
export async function waitForCommand(id: string, opts: { timeoutMs?: number; intervalMs?: number } = {}): Promise<CommandStatus> {
  const deadline = Date.now() + (opts.timeoutMs ?? 90_000);
  for (;;) {
    const c = await api.command(id);
    if (c.status === "done" || c.status === "failed") return c;
    if (Date.now() > deadline) return c;
    await new Promise((r) => setTimeout(r, opts.intervalMs ?? 2000));
  }
}

export function commandMessage(c: CommandStatus): string {
  const r = c.result as { message?: string } | undefined;
  if (c.status === "pending" || c.status === "sent") return "Waiting for the agent (it syncs every 15 s)…";
  return r?.message ?? c.status;
}
