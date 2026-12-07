import { z } from "zod";
import { ConnectionId, AgentId, Identifier, IsoDateTime } from "./common.ts";

/**
 * Connections hold NON-SECRET settings only. Secrets (passwords, private keys, passphrases) live in the
 * agent's .env inside the customer network. The control plane stores only the *name* of the env var the
 * agent should read (`*Env` fields). This keeps MCP safety rule #1 structural, not just policy.
 */
const EnvVarName = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]{0,127}$/, "must be an UPPER_SNAKE_CASE environment variable name");

const Host = z.string().min(1).max(255);
const Port = z.number().int().min(1).max(65535);

export const PostgresSourceSettings = z.object({
  host: Host,
  port: Port.default(5432),
  database: Identifier,
  user: Identifier,
  passwordEnv: EnvVarName,
  sslMode: z.enum(["disable", "require", "verify-ca", "verify-full"]).default("disable"),
  /** Logical replication slot. One slot per pipeline; must be unique on the server. */
  slotName: z
    .string()
    .regex(/^[a-z0-9_]{1,63}$/)
    .optional(),
  publicationName: z
    .string()
    .regex(/^[a-z0-9_]{1,63}$/)
    .optional(),
});
export type PostgresSourceSettings = z.infer<typeof PostgresSourceSettings>;

export const MySqlSourceSettings = z.object({
  host: Host,
  port: Port.default(3306),
  user: Identifier,
  passwordEnv: EnvVarName,
  /** Unique replica server id this agent presents to MySQL. */
  serverId: z.number().int().min(1).max(4294967295),
  sslMode: z.enum(["disabled", "preferred", "required", "verify_ca", "verify_identity"]).default("preferred"),
});
export type MySqlSourceSettings = z.infer<typeof MySqlSourceSettings>;

export const PostgresDestinationSettings = z.object({
  host: Host,
  port: Port.default(5432),
  database: Identifier,
  user: Identifier,
  passwordEnv: EnvVarName,
  sslMode: z.enum(["disable", "require", "verify-ca", "verify-full"]).default("disable"),
  /** Default schema for landed tables. */
  schema: Identifier.default("public"),
});
export type PostgresDestinationSettings = z.infer<typeof PostgresDestinationSettings>;

export const SnowflakeAuth = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("key_pair"),
    /** Path to the PKCS#8 private key file, on the agent host. */
    privateKeyPath: z.string().min(1),
    privateKeyPassphraseEnv: EnvVarName.optional(),
  }),
  z.object({
    method: z.literal("password"),
    passwordEnv: EnvVarName,
  }),
]);
export type SnowflakeAuth = z.infer<typeof SnowflakeAuth>;

export const SnowflakeDestinationSettings = z.object({
  /** `orgname-accountname` */
  account: z.string().regex(/^[A-Za-z0-9_]+-[A-Za-z0-9_]+$/, "must be orgname-accountname"),
  user: Identifier,
  auth: SnowflakeAuth,
  role: Identifier,
  warehouse: Identifier,
  database: Identifier,
  schema: Identifier,
  staging: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("table_stage") }),
      z.object({ kind: z.literal("named_stage"), stageName: Identifier }),
    ])
    .default({ kind: "table_stage" }),
  identifierCase: z.enum(["preserve", "upper"]).default("preserve"),
  timestampType: z.enum(["TIMESTAMP_NTZ", "TIMESTAMP_TZ"]).default("TIMESTAMP_NTZ"),
  queryTag: z.string().max(2000).default("logbridge"),
  maxFileSizeMb: z.number().int().min(1).max(5000).default(100),
});
export type SnowflakeDestinationSettings = z.infer<typeof SnowflakeDestinationSettings>;

export const ConnectionType = z.enum(["postgres_source", "mysql_source", "postgres_destination", "snowflake_destination"]);
export type ConnectionType = z.infer<typeof ConnectionType>;

export const ConnectionInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("postgres_source"), name: z.string().min(1).max(100), agentId: AgentId, settings: PostgresSourceSettings }),
  z.object({ type: z.literal("mysql_source"), name: z.string().min(1).max(100), agentId: AgentId, settings: MySqlSourceSettings }),
  z.object({ type: z.literal("postgres_destination"), name: z.string().min(1).max(100), agentId: AgentId, settings: PostgresDestinationSettings }),
  z.object({ type: z.literal("snowflake_destination"), name: z.string().min(1).max(100), agentId: AgentId, settings: SnowflakeDestinationSettings }),
]);
export type ConnectionInput = z.infer<typeof ConnectionInput>;

export const Connection = z.intersection(
  ConnectionInput,
  z.object({
    id: ConnectionId,
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
    lastTest: z
      .object({ ok: z.boolean(), at: IsoDateTime, message: z.string().optional() })
      .optional(),
  }),
);
export type Connection = z.infer<typeof Connection>;

export const isSourceType = (t: ConnectionType) => t === "postgres_source" || t === "mysql_source";
export const isDestinationType = (t: ConnectionType) => !isSourceType(t);
