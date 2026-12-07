import pg from "pg";

/** Connection settings for the local compose stack. Dev defaults match compose.yaml; override via env. */
export function sourcePool(): pg.Pool {
  return new pg.Pool({
    host: process.env.E2E_SOURCE_HOST ?? "localhost",
    port: Number(process.env.E2E_SOURCE_PORT ?? 5433),
    database: "shop",
    user: "postgres",
    password: process.env.PG_SOURCE_ADMIN_PASSWORD ?? "postgres",
    max: 8,
    options: "-c TimeZone=UTC",
  });
}

export function targetPool(): pg.Pool {
  return new pg.Pool({
    host: process.env.E2E_TARGET_HOST ?? "localhost",
    port: Number(process.env.E2E_TARGET_PORT ?? 5434),
    database: "warehouse",
    user: "postgres",
    password: process.env.PG_TARGET_PASSWORD ?? "postgres",
    max: 4,
    options: "-c TimeZone=UTC",
  });
}

export function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
