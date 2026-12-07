import type { Hono } from "hono";
import type { RateLimiter } from "../auth.ts";
import type { Entities } from "../db/entities.ts";
import type { Logger } from "../logger.ts";
import type { Services } from "../services/services.ts";

export interface McpDeps {
  services: Services;
  limiter: RateLimiter;
  log: Logger;
  db: Entities;
}

/** Placeholder: the MCP server is mounted at /mcp in the MCP milestone. */
export function mountMcp(_app: Hono, _deps: McpDeps): void {}
