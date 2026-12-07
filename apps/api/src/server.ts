import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDynamoClient, ensureTable, pingTable } from "./db/dynamo.ts";
import { createLogger } from "./logger.ts";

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

const app = createApp({
  log,
  healthChecks: [{ name: "dynamodb", check: () => pingTable(dynamo, config.DYNAMODB_TABLE) }],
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
