import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ApiError } from "@logbridge/contracts";
import { RateLimiter } from "./auth.ts";
import { VERSION } from "./config.ts";
import type { Logger } from "./logger.ts";
import { healthRoutes, type HealthCheck } from "./routes/health.ts";
import { v1Routes } from "./routes/v1.ts";
import type { Services } from "./services/services.ts";
import { ApiProblem } from "./util.ts";

export interface AppDeps {
  log: Logger;
  /** Named dependency checks run by /v1/health (DynamoDB now; more later). */
  healthChecks: HealthCheck[];
  services?: Services;
  /** Browser origins allowed to call the API and /mcp. Requests without an Origin header (CLIs, agents) pass. */
  allowedOrigins?: string[];
  devLogin?: boolean;
  /** Requests per minute per API token (REST and MCP). */
  tokenRateLimit?: number;
  /** Extra routes mounted on the same app (e.g. /mcp). */
  mount?: (app: Hono, limiter: RateLimiter) => void;
}

/**
 * The one Hono app. The local Node server and (week 2) the Lambda handler both wrap this, so routes, auth and
 * audit live in exactly one place.
 */
export function createApp(deps: AppDeps) {
  const app = new Hono();
  const limiter = new RateLimiter(deps.tokenRateLimit ?? 120);

  app.use("*", async (c, next) => {
    const start = performance.now();
    await next();
    deps.log.info("request", {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Math.round(performance.now() - start),
    });
  });

  // Origin validation (MCP safety rule 6; also blocks DNS-rebinding against the local API).
  if (deps.allowedOrigins) {
    const allowed = new Set(deps.allowedOrigins);
    app.use("*", async (c, next) => {
      const origin = c.req.header("origin");
      if (origin && !allowed.has(origin)) {
        return c.json<ApiError>({ error: { code: "forbidden_origin", message: "Origin not allowed" } }, 403);
      }
      await next();
    });
  }

  app.route("/v1", healthRoutes(deps.healthChecks, VERSION));
  if (deps.services) app.route("/v1", v1Routes(deps.services, limiter, { devLogin: deps.devLogin ?? false }));
  deps.mount?.(app, limiter);

  app.notFound((c) => c.json<ApiError>({ error: { code: "not_found", message: "Route not found" } }, 404));

  app.onError((err, c) => {
    if (err instanceof ApiProblem) {
      return c.json<ApiError>({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } }, err.status);
    }
    if (err instanceof HTTPException) {
      return c.json<ApiError>({ error: { code: "http_error", message: err.message } }, err.status);
    }
    deps.log.error("unhandled error", { err, path: c.req.path });
    return c.json<ApiError>({ error: { code: "internal", message: "Internal server error" } }, 500);
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
