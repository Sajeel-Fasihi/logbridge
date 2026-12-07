import { Hono } from "hono";
import type { HealthResponse } from "@logbridge/contracts";

export interface HealthCheck {
  name: string;
  check: () => Promise<void>;
}

const TIMEOUT_MS = 2000;

async function runCheck(hc: HealthCheck) {
  const start = performance.now();
  try {
    await Promise.race([
      hc.check(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS)),
    ]);
    return { name: hc.name, ok: true, latencyMs: Math.round(performance.now() - start) };
  } catch (err) {
    // Error class name only: driver messages can echo hostnames or connection strings.
    const message = err instanceof Error ? (err.message === "timeout" ? "timeout" : err.name) : "error";
    return { name: hc.name, ok: false, latencyMs: Math.round(performance.now() - start), message };
  }
}

export function healthRoutes(checks: HealthCheck[], version: string) {
  const r = new Hono();

  /** Liveness: process is up. Never touches dependencies. */
  r.get("/health/live", (c) => c.json({ status: "ok" }));

  /** Readiness + dependency status. 503 when any dependency is down. */
  r.get("/health", async (c) => {
    const dependencies = await Promise.all(checks.map(runCheck));
    const ok = dependencies.every((d) => d.ok);
    const body: HealthResponse = {
      status: ok ? "ok" : "degraded",
      service: "logbridge-api",
      version,
      time: new Date().toISOString(),
      dependencies,
    };
    return c.json(body, ok ? 200 : 503);
  });

  return r;
}
