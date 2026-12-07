import { randomBytes } from "node:crypto";
import { serve } from "@hono/node-server";

import { createApp } from "./app.ts";
import { DevJwtAuthProvider } from "./auth.ts";
import { loadConfig } from "./config.ts";
import { createDocumentClient, createDynamoClient, ensureTable, pingTable } from "./db/dynamo.ts";
import { createEntities } from "./db/entities.ts";
import { createLogger } from "./logger.ts";
import { createServices } from "./services/services.ts";
import { systemClock } from "./util.ts";
import { mountMcp } from "./mcp/server.ts";

const config = loadConfig();
const log = createLogger(config.LOG_LEVEL, { service: "logbridge-api" });
const dynamo = createDynamoClient(config);

if (config.DYNAMODB_AUTO_CREATE) {
  // DynamoDB Local may still be starting when the API boots under compose; retry briefly.
  for (let attempt = 1; ; attempt++) {
    try {
      await ensureTable(dynamo, config.DYNAMODB_TABLE, log);
      break;
    } catch (err) {
      if (attempt >= 15) throw err;
      log.warn("dynamodb not ready, retrying", { attempt });
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

const jwtSecret = config.JWT_SECRET ?? randomBytes(32).toString("hex");
if (!config.JWT_SECRET) log.warn("JWT_SECRET not set; generated a random one (sign-ins reset on restart)");

const entities = createEntities({ client: createDocumentClient(dynamo), table: config.DYNAMODB_TABLE });
const services = createServices({
  db: entities,
  clock: systemClock,
  log,
  auth: new DevJwtAuthProvider(jwtSecret),
  agentApiUrl: config.AGENT_API_URL,
  agentImage: config.AGENT_IMAGE,
});

const app = createApp({
  log,
  healthChecks: [{ name: "dynamodb", check: () => pingTable(dynamo, config.DYNAMODB_TABLE) }],
  services,
  allowedOrigins: config.ALLOWED_ORIGINS,
  devLogin: config.DEV_LOGIN,
  tokenRateLimit: config.TOKEN_RATE_LIMIT_PER_MIN,
  mount: (a, limiter) => mountMcp(a, { services, limiter, log, db: entities }),
});

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: "0.0.0.0" }, (info) => {
  log.info("api listening", { port: info.port });
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    log.info("shutting down", { signal: sig });
    server.close(() => process.exit(0));
  });
}
