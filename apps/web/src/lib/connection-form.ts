import { ConnectionInput } from "@logbridge/contracts";
import type { ConnType } from "./connection-types";

export interface FieldSpec {
  key: string; // dotted path into settings, e.g. "auth.method"
  label: string;
  kind: "text" | "number" | "select" | "env";
  options?: { value: string; label: string }[];
  default?: string;
  placeholder?: string;
  hint?: string;
  optional?: boolean;
  /** Only shown when another field has a given value. */
  when?: { key: string; equals: string };
}

const envHint = "Name of the environment variable on the agent host that holds the secret. The value never leaves your network.";

const pgSsl = [
  { value: "disable", label: "disable" }, { value: "require", label: "require" },
  { value: "verify-ca", label: "verify-ca" }, { value: "verify-full", label: "verify-full" },
];

export const FORM_FIELDS: Record<ConnType, FieldSpec[]> = {
  postgres_source: [
    { key: "host", label: "Host", kind: "text", placeholder: "db.internal" },
    { key: "port", label: "Port", kind: "number", default: "5432" },
    { key: "database", label: "Database", kind: "text" },
    { key: "user", label: "User", kind: "text", placeholder: "lb_replicator" },
    { key: "passwordEnv", label: "Password env var", kind: "env", default: "PG_SOURCE_PASSWORD", hint: envHint },
    { key: "sslMode", label: "SSL mode", kind: "select", options: pgSsl, default: "disable" },
    { key: "publicationName", label: "Publication", kind: "text", optional: true, placeholder: "logbridge_pub", hint: "Defaults to logbridge_pub." },
    { key: "slotName", label: "Replication slot", kind: "text", optional: true, hint: "Defaults to lb_<pipeline id>." },
  ],
  mysql_source: [
    { key: "host", label: "Host", kind: "text" },
    { key: "port", label: "Port", kind: "number", default: "3306" },
    { key: "user", label: "User", kind: "text", placeholder: "lb_replicator" },
    { key: "passwordEnv", label: "Password env var", kind: "env", default: "MYSQL_SOURCE_PASSWORD", hint: envHint },
    { key: "serverId", label: "Replica server id", kind: "number", default: "5401", hint: "Unique among the server's replicas." },
    {
      key: "sslMode", label: "SSL mode", kind: "select", default: "preferred",
      options: ["disabled", "preferred", "required", "verify_ca", "verify_identity"].map((v) => ({ value: v, label: v })),
    },
  ],
  postgres_destination: [
    { key: "host", label: "Host", kind: "text" },
    { key: "port", label: "Port", kind: "number", default: "5432" },
    { key: "database", label: "Database", kind: "text" },
    { key: "user", label: "User", kind: "text" },
    { key: "passwordEnv", label: "Password env var", kind: "env", default: "PG_TARGET_PASSWORD", hint: envHint },
    { key: "sslMode", label: "SSL mode", kind: "select", options: pgSsl, default: "disable" },
    { key: "schema", label: "Schema", kind: "text", default: "public", hint: "Default schema for landed tables." },
  ],
  snowflake_destination: [
    { key: "account", label: "Account identifier", kind: "text", placeholder: "myorg-myaccount", hint: "orgname-accountname" },
    { key: "user", label: "User", kind: "text", placeholder: "LOGBRIDGE" },
    {
      key: "auth.method", label: "Authentication", kind: "select", default: "key_pair",
      options: [{ value: "key_pair", label: "Key pair (recommended)" }, { value: "password", label: "Password" }],
    },
    { key: "auth.privateKeyPath", label: "Private key path (on agent host)", kind: "text", placeholder: "/secrets/snowflake_key.p8", when: { key: "auth.method", equals: "key_pair" } },
    { key: "auth.privateKeyPassphraseEnv", label: "Key passphrase env var", kind: "env", optional: true, hint: envHint, when: { key: "auth.method", equals: "key_pair" } },
    { key: "auth.passwordEnv", label: "Password env var", kind: "env", default: "SNOWFLAKE_PASSWORD", hint: envHint, when: { key: "auth.method", equals: "password" } },
    { key: "role", label: "Role", kind: "text", placeholder: "LOGBRIDGE_ROLE" },
    { key: "warehouse", label: "Warehouse", kind: "text", placeholder: "LOGBRIDGE_WH" },
    { key: "database", label: "Database", kind: "text" },
    { key: "schema", label: "Schema", kind: "text" },
    {
      key: "staging.kind", label: "Staging", kind: "select", default: "table_stage",
      options: [{ value: "table_stage", label: "Table stage (default)" }, { value: "named_stage", label: "Named internal stage" }],
    },
    { key: "staging.stageName", label: "Stage name", kind: "text", when: { key: "staging.kind", equals: "named_stage" } },
    { key: "identifierCase", label: "Identifier case", kind: "select", default: "preserve", options: [{ value: "preserve", label: "Preserve source case (quoted)" }, { value: "upper", label: "Upper-case" }] },
    { key: "timestampType", label: "Timestamps", kind: "select", default: "TIMESTAMP_NTZ", options: [{ value: "TIMESTAMP_NTZ", label: "TIMESTAMP_NTZ (UTC)" }, { value: "TIMESTAMP_TZ", label: "TIMESTAMP_TZ" }] },
    { key: "queryTag", label: "Query tag", kind: "text", default: "logbridge" },
    { key: "maxFileSizeMb", label: "Max file size (MB)", kind: "number", default: "100" },
  ],
};

export const defaultValues = (type: ConnType): Record<string, string> =>
  Object.fromEntries(FORM_FIELDS[type].map((f) => [f.key, f.default ?? ""]));

export const visibleFields = (type: ConnType, values: Record<string, string>) =>
  FORM_FIELDS[type].filter((f) => !f.when || values[f.when.key] === f.when.equals);

/** Builds the nested settings object from flat form values (hidden and empty optional fields are dropped). */
export function buildSettings(type: ConnType, values: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of visibleFields(type, values)) {
    const raw = (values[f.key] ?? "").trim();
    if (raw === "" && f.optional) continue;
    const v: unknown = f.kind === "number" ? (raw === "" ? undefined : Number(raw)) : raw;
    if (v === undefined) continue;
    const parts = f.key.split(".");
    let cur = out;
    for (const p of parts.slice(0, -1)) cur = (cur[p] ??= {}) as Record<string, unknown>;
    cur[parts[parts.length - 1]!] = v;
  }
  return out;
}

/** Validates with the shared contract, so the UI and API agree on every rule. Returns errors by field key. */
export function validateConnection(input: { type: ConnType; name: string; agentId: string; settings: Record<string, unknown> }) {
  const r = ConnectionInput.safeParse(input);
  if (r.success) return { ok: true as const, value: r.data, errors: {} as Record<string, string> };
  const errors: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const path = issue.path.map(String);
    const key = path[0] === "settings" ? path.slice(1).join(".") : path.join(".");
    errors[key || "form"] ??= issue.message;
  }
  return { ok: false as const, errors };
}
