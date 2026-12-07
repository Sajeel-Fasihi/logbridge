import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ApiError } from "@logbridge/contracts";
import { VERSION } from "./config.ts";
import type { Logger } from "./logger.ts";
import { healthRoutes, type HealthCheck } from "./routes/health.ts";

export interface AppDeps {
  log: Logger;
  /** Named dependency checks run by /v1/health (DynamoDB now; more later). */
  healthChecks: HealthCheck[];
}

/**
 * The one Hono app. The local Node server and (week 2) the Lambda handler both wrap this, so routes, auth and
 * audit live in exactly one place. /mcp will be mounted here on Day 5.
 */
export function createApp(deps: AppDeps) {
  const app = new Hono();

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

  app.route("/v1", healthRoutes(deps.healthChecks, VERSION));

  app.notFound((c) => c.json<ApiError>({ error: { code: "not_found", message: "Route not found" } }, 404));

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json<ApiError>({ error: { code: "http_error", message: err.message } }, err.status);
    }
    deps.log.error("unhandled error", { err, path: c.req.path });
    return c.json<ApiError>({ error: { code: "internal", message: "Internal server error" } }, 500);
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
