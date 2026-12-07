import { describe, expect, it } from "vitest";
import { HealthResponse } from "@logbridge/contracts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createLogger } from "../src/logger.ts";

const silent = createLogger("error", {}, () => {});

describe("GET /v1/health", () => {
  it("returns 200 and a contract-valid body when dependencies are up", async () => {
    const app = createApp({ log: silent, healthChecks: [{ name: "dynamodb", check: async () => {} }] });
    const res = await app.request("/v1/health");
    expect(res.status).toBe(200);
    const body = HealthResponse.parse(await res.json());
    expect(body.status).toBe("ok");
    expect(body.dependencies).toEqual([expect.objectContaining({ name: "dynamodb", ok: true })]);
  });

  it("returns 503 degraded and does not leak the driver error message", async () => {
    const app = createApp({
      log: silent,
      healthChecks: [
        {
          name: "dynamodb",
          check: async () => {
            const e = new Error("connect ECONNREFUSED secret-host.internal:8000");
            e.name = "NetworkingError";
            throw e;
          },
        },
      ],
    });
    const res = await app.request("/v1/health");
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("secret-host");
    expect(HealthResponse.parse(JSON.parse(text)).status).toBe("degraded");
  });

  it("liveness never touches dependencies", async () => {
    let called = false;
    const app = createApp({ log: silent, healthChecks: [{ name: "x", check: async () => void (called = true) }] });
    const res = await app.request("/v1/health/live");
    expect(res.status).toBe(200);
    expect(called).toBe(false);
  });

  it("unknown routes return the standard error envelope", async () => {
    const app = createApp({ log: silent, healthChecks: [] });
    const res = await app.request("/v1/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Route not found" } });
  });
});

describe("loadConfig", () => {
  it("applies local defaults", () => {
    const c = loadConfig({});
    expect(c.PORT).toBe(8787);
    expect(c.DYNAMODB_TABLE).toBe("logbridge");
    expect(c.DYNAMODB_AUTO_CREATE).toBe(false);
  });

  it("reports bad values without echoing them", () => {
    expect(() => loadConfig({ DYNAMODB_ENDPOINT: "not a url with s3cr3t" })).toThrow(/DYNAMODB_ENDPOINT/);
    expect(() => loadConfig({ DYNAMODB_ENDPOINT: "not a url with s3cr3t" })).not.toThrow(/s3cr3t/);
  });
});
