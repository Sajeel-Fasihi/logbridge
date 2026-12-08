import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().default(8787),
  /** DynamoDB Local in week 1; unset in AWS so the SDK uses the regional endpoint. */
  DYNAMODB_ENDPOINT: z.url().optional(),
  DYNAMODB_TABLE: z.string().default("logbridge"),
  AWS_REGION: z.string().default("us-east-1"),
  /** Create the table on startup if missing. Local only; CDK owns the table in AWS. */
  DYNAMODB_AUTO_CREATE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Comma-separated origins allowed to call /mcp and the REST API from a browser. */
  ALLOWED_ORIGINS: z
    .string()
    .default("http://localhost:5173,http://localhost:8787")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** HS256 secret for local dev sessions. If unset, a random one is generated at boot (sessions reset on restart). */
  JWT_SECRET: z.string().min(32).optional(),
  /** Enables POST /v1/auth/dev-login (local only; Cognito replaces it in AWS). */
  DEV_LOGIN: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /** URL agents use to reach this API (shown in the docker run one-liner). */
  AGENT_API_URL: z.string().default("http://host.docker.internal:8787"),
  AGENT_IMAGE: z.string().default("logbridge/agent:dev"),
  TOKEN_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(120),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    // Print only field paths and messages, never values (they may contain secrets).
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}

export const VERSION = "0.1.0";
