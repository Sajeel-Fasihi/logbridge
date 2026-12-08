import type { Connection } from "./types";

export type ConnType = Connection["type"];

export const CONNECTION_TYPES: { type: ConnType; label: string; role: "source" | "destination" }[] = [
  { type: "postgres_source", label: "PostgreSQL (source)", role: "source" },
  { type: "mysql_source", label: "MySQL 8 (source)", role: "source" },
  { type: "snowflake_destination", label: "Snowflake (destination)", role: "destination" },
  { type: "postgres_destination", label: "PostgreSQL (destination)", role: "destination" },
];

export const typeLabel = (t: string) => CONNECTION_TYPES.find((x) => x.type === t)?.label ?? t;
export const isSource = (t: string) => t === "postgres_source" || t === "mysql_source";

/** One-line, non-secret summary of where a connection points. */
export function connectionTarget(c: Connection): string {
  const s = c.settings as Record<string, unknown>;
  if (c.type === "snowflake_destination") return `${s.account} · ${s.database}.${s.schema}`;
  const hostPort = `${s.host}:${s.port ?? ""}`;
  if (c.type === "mysql_source") return hostPort;
  if (c.type === "postgres_destination") return `${hostPort}/${s.database} · schema ${s.schema ?? "public"}`;
  return `${hostPort}/${s.database}`;
}
