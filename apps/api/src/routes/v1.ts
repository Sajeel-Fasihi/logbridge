import { Hono, type Context, type MiddlewareHandler } from "hono";
import {
  AddTablesInput,
  AgentCreateInput,
  DevLoginInput,
  ResyncTableInput,
  RunValidationInput,
  TokenCreateInput,
} from "@logbridge/contracts";
import type { Principal, RateLimiter } from "../auth.ts";
import type { Services } from "../services/services.ts";
import { ApiProblem, parse } from "../util.ts";

type Env = { Variables: { principal: Principal } };

const bearer = (c: Context) => {
  const h = c.req.header("authorization") ?? "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : null;
};

/**
 * Resolves the caller. Accepted credentials:
 *  - `lb_pat_...` API tokens (scope read/write), channel "api"
 *  - session JWTs from sign-in, channel "ui" when sent by the web app (X-Logbridge-Client: web), else "api"
 * Agent tokens are rejected here; they are only valid on /v1/agent/*.
 */
export function userAuth(services: Services, limiter: RateLimiter): MiddlewareHandler<Env> {
  return async (c, next) => {
    const token = bearer(c);
    if (!token) throw new ApiProblem(401, "unauthorized", "Missing bearer token");
    let p: Principal | null = null;
    if (token.startsWith("lb_pat_")) p = await services.principalFromApiToken(token, "api");
    else if (token.startsWith("lb_agt_")) throw new ApiProblem(403, "forbidden", "Agent tokens can only call /v1/agent/*");
    else p = await services.principalFromSession(token, c.req.header("x-logbridge-client") === "web" ? "ui" : "api");
    if (!p) throw new ApiProblem(401, "unauthorized", "Invalid or expired token");
    if (p.kind === "token") {
      const retry = limiter.hit(p.actorId);
      if (retry) {
        c.header("Retry-After", String(retry));
        throw new ApiProblem(429, "rate_limited", "Too many requests for this token");
      }
    }
    c.set("principal", p);
    await next();
  };
}

export function agentAuth(services: Services): MiddlewareHandler<Env> {
  return async (c, next) => {
    const token = bearer(c);
    if (!token?.startsWith("lb_agt_")) throw new ApiProblem(401, "unauthorized", "Agent token required");
    const p = await services.principalFromAgentToken(token);
    if (!p) throw new ApiProblem(401, "unauthorized", "Invalid agent token");
    c.set("principal", p);
    await next();
  };
}

const body = async (c: Context) => {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
};

export function v1Routes(services: Services, limiter: RateLimiter, opts: { devLogin: boolean }) {
  const r = new Hono<Env>();

  // ---- public
  if (opts.devLogin) {
    r.post("/auth/dev-login", async (c) => {
      const input = parse(DevLoginInput, await body(c));
      return c.json(await services.devLogin(input.email, input.name));
    });
  }

  // ---- agent channel
  r.post("/agent/sync", agentAuth(services), async (c) => c.json(await services.agentSync(c.get("principal"), await body(c))));

  // ---- everything else needs a user session or API token
  const u = new Hono<Env>();
  u.use("*", userAuth(services, limiter));
  const P = (c: Context<Env>) => c.get("principal");

  u.get("/me", async (c) => c.json(await services.me(P(c))));

  u.get("/tokens", async (c) => c.json({ tokens: await services.listTokens(P(c)) }));
  u.post("/tokens", async (c) => c.json(await services.createToken(P(c), parse(TokenCreateInput, await body(c))), 201));
  u.delete("/tokens/:id", async (c) => c.json(await services.revokeToken(P(c), c.req.param("id"))));

  u.get("/agents", async (c) => c.json({ agents: await services.listAgents(P(c)) }));
  u.post("/agents", async (c) => c.json(await services.createAgent(P(c), parse(AgentCreateInput, await body(c))), 201));
  u.get("/agents/:id", async (c) => c.json(await services.getAgent(P(c), c.req.param("id"))));
  u.delete("/agents/:id", async (c) => c.json(await services.deleteAgent(P(c), c.req.param("id"))));

  u.get("/connections", async (c) => c.json({ connections: await services.listConnections(P(c)) }));
  u.post("/connections", async (c) => c.json(await services.createConnection(P(c), await body(c)), 201));
  u.get("/connections/:id", async (c) => c.json(await services.getConnection(P(c), c.req.param("id"))));
  u.patch("/connections/:id", async (c) => c.json(await services.updateConnection(P(c), c.req.param("id"), await body(c))));
  u.delete("/connections/:id", async (c) => c.json(await services.deleteConnection(P(c), c.req.param("id"))));
  u.post("/connections/:id/test", async (c) => c.json(await services.testConnection(P(c), c.req.param("id")), 202));
  u.get("/connections/:id/tables", async (c) =>
    c.json(await services.listSourceTables(P(c), c.req.param("id"), c.req.query("refresh") === "true")),
  );
  u.get("/connections/:id/prerequisites", async (c) =>
    c.json(await services.sourcePrerequisites(P(c), c.req.param("id"), c.req.query("recheck") === "true")),
  );

  u.get("/commands/:id", async (c) => c.json(await services.getCommand(P(c), c.req.param("id"))));

  u.get("/pipelines", async (c) => c.json({ pipelines: await services.listPipelines(P(c)) }));
  u.post("/pipelines", async (c) => c.json(await services.createPipeline(P(c), await body(c)), 201));
  u.get("/pipelines/:id", async (c) => c.json(await services.getPipeline(P(c), c.req.param("id"))));
  u.patch("/pipelines/:id", async (c) => c.json(await services.updatePipeline(P(c), c.req.param("id"), await body(c))));
  u.delete("/pipelines/:id", async (c) => c.json(await services.deletePipeline(P(c), c.req.param("id"))));
  u.post("/pipelines/:id/start", async (c) => c.json(await services.startPipeline(P(c), c.req.param("id"))));
  u.post("/pipelines/:id/pause", async (c) => c.json(await services.pausePipeline(P(c), c.req.param("id"))));
  u.post("/pipelines/:id/resume", async (c) => c.json(await services.resumePipeline(P(c), c.req.param("id"))));
  u.post("/pipelines/:id/tables", async (c) =>
    c.json(await services.addTables(P(c), c.req.param("id"), parse(AddTablesInput, await body(c)).tables)),
  );
  u.post("/pipelines/:id/resync", async (c) =>
    c.json(await services.resyncTable(P(c), c.req.param("id"), parse(ResyncTableInput, await body(c)).table), 202),
  );
  u.get("/pipelines/:id/status", async (c) => c.json(await services.pipelineStatus(P(c), c.req.param("id"))));
  u.get("/pipelines/:id/metrics", async (c) => c.json({ metrics: await services.pipelineMetrics(P(c), c.req.param("id"), c.req.query("since")) }));
  u.get("/pipelines/:id/errors", async (c) =>
    c.json({ errors: await services.pipelineErrors(P(c), c.req.param("id"), Number(c.req.query("limit") ?? 50)) }),
  );
  u.post("/pipelines/:id/validations", async (c) =>
    c.json(await services.runValidation(P(c), c.req.param("id"), parse(RunValidationInput, await body(c)).tables), 202),
  );
  u.get("/pipelines/:id/validations/latest", async (c) => {
    const report = await services.getValidationReport(P(c), c.req.param("id"));
    if (!report) throw new ApiProblem(404, "not_found", "No validation has run for this pipeline");
    return c.json(report);
  });

  u.get("/audit", async (c) =>
    c.json(await services.listAudit(P(c), { limit: Number(c.req.query("limit") ?? 100), ...(c.req.query("cursor") ? { cursor: c.req.query("cursor")! } : {}) })),
  );

  r.route("/", u);
  return r;
}
