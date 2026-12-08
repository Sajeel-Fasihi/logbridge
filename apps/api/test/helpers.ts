import { DeleteTableCommand } from "@aws-sdk/client-dynamodb";

import { createApp } from "../src/app.ts";
import { DevJwtAuthProvider } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { createDocumentClient, createDynamoClient, ensureTable } from "../src/db/dynamo.ts";
import { createEntities } from "../src/db/entities.ts";
import { createLogger } from "../src/logger.ts";
import { createServices } from "../src/services/services.ts";
import { randomId, type Clock } from "../src/util.ts";

/**
 * Builds the full app against DynamoDB Local (a fresh table per test file). Requires DynamoDB Local on
 * DYNAMODB_ENDPOINT (default http://localhost:8000, i.e. `docker compose up dynamodb-local`).
 */
export async function testApp(opts: { clock?: Clock; tokenRateLimit?: number; mount?: (app: Parameters<NonNullable<Parameters<typeof createApp>[0]["mount"]>>[0], limiter: Parameters<NonNullable<Parameters<typeof createApp>[0]["mount"]>>[1], ctx: { services: ReturnType<typeof createServices>; db: ReturnType<typeof createEntities> }) => void } = {}) {
  const config = loadConfig({ DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT ?? "http://localhost:8000" });
  const table = `logbridge_test_${randomId(8)}`;
  const log = createLogger("error", {}, () => {});
  const dynamo = createDynamoClient(config);
  await ensureTable(dynamo, table, log);
  const db = createEntities({ client: createDocumentClient(dynamo), table });
  const services = createServices({
    db,
    clock: opts.clock ?? { now: () => new Date() },
    log,
    auth: new DevJwtAuthProvider("x".repeat(32)),
    agentApiUrl: "http://api:8787",
    agentImage: "logbridge/agent:test",
  });
  const app = createApp({
    log,
    healthChecks: [],
    services,
    allowedOrigins: ["http://localhost:5173"],
    devLogin: true,
    tokenRateLimit: opts.tokenRateLimit ?? 1000,
    ...(opts.mount ? { mount: (a, l) => opts.mount!(a, l, { services, db }) } : {}),
  });

  const call = async (method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, text };
  };

  const cleanup = () => dynamo.send(new DeleteTableCommand({ TableName: table }));
  return { app, services, db, call, cleanup };
}
