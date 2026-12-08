/**
 * Managed-mode end-to-end test: everything is configured through the REST API, the agent pulls it on sync.
 *
 *   docker compose up -d --build api postgres-source postgres-target mysql-source dynamodb-local
 *   pnpm --filter @logbridge/e2e managed [--minutes 2] [--rate 3000]
 *
 * 1. Signs in, registers an agent, starts the `agent-managed` container with its token.
 * 2. Creates connections (Postgres + MySQL sources, two Postgres destination schemas), runs test_connection,
 *    list_tables and check_prerequisites through the agent.
 * 3. Creates and starts two pipelines (Postgres -> managed_pg, MySQL -> managed_my); waits for streaming.
 * 4. Runs a mixed workload on both sources, then full-compares every table (row hashes by primary key).
 * 5. Runs row-count validation through the API, damages a destination table and re-syncs it, compares again.
 */
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";
import type pg from "pg";
import { compareTable, isClean, type TableDiff } from "./compare.ts";
import { arg, sleep, sourcePool, targetPool } from "./db.ts";
import { runWorkload } from "./workload.ts";

const API = process.env.E2E_API_URL ?? "http://localhost:8787";
const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const PG_TABLES = ["public.customers", "public.products", "public.orders"];
const MY_TABLES = ["shop.customers", "shop.products", "shop.orders"];

let session = "";
async function api<T = any>(method: string, path: string, body?: unknown, token = session): Promise<T> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function waitFor<T>(what: string, seconds: number, fn: () => Promise<T | undefined | null | false>): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const v = await fn().catch((e) => {
      if (Date.now() > deadline) throw e;
      return undefined;
    });
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(2000);
  }
}

async function command(commandId: string, what: string) {
  const c = await waitFor(what, 120, async () => {
    const x = await api("GET", `/v1/commands/${commandId}`);
    return x.status === "done" || x.status === "failed" ? x : undefined;
  });
  const result = c.result as { ok: boolean; message?: string; data?: any };
  console.log(`  ${what}: ${c.status} - ${result?.message ?? ""}`);
  if (c.status !== "done") throw new Error(`${what} failed: ${result?.message}`);
  return result;
}

function compose(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("docker", ["compose", ...args], { cwd: REPO_ROOT, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`docker compose ${args.join(" ")} failed`);
}

// ---------------------------------------------------------------- MySQL helpers
const myPool = () =>
  mysql.createPool({ host: "localhost", port: Number(process.env.E2E_MYSQL_PORT ?? 3307), user: "root", password: process.env.MYSQL_ROOT_PASSWORD ?? "root", database: "shop", connectionLimit: 4, dateStrings: true });

async function mysqlWorkload(pool: mysql.Pool, changes: number) {
  const [[{ maxId }]] = (await pool.query("SELECT MAX(id) AS maxId FROM orders")) as any;
  for (let i = 0; i < changes; i++) {
    const p = Math.random();
    const id = 1 + Math.floor(Math.random() * Number(maxId));
    if (p < 0.4) await pool.query("INSERT INTO orders (customer_id, product_id, quantity, amount, status, ordered_on) VALUES (?, ?, 2, 19.99, 'new', CURRENT_DATE)", [1 + (i % 1000), 1 + (i % 200)]);
    else if (p < 0.8) await pool.query("UPDATE orders SET status = 'paid', quantity = quantity % 5 + 1 WHERE id = ?", [id]);
    else if (p < 0.9) await pool.query("UPDATE products SET price = price + 1 WHERE id = ?", [1 + (i % 200)]);
    else await pool.query("DELETE FROM orders WHERE id = ?", [id]);
  }
}

/** MySQL vs Postgres row-hash compare, with per-type normalisation to the same text. JSON columns are skipped. */
async function compareMysqlTable(my: mysql.Pool, dst: pg.Pool, table: string, targetSchema: string): Promise<TableDiff> {
  const [db, name] = table.split(".") as [string, string];
  const [cols] = (await my.query(
    "SELECT column_name AS c, data_type AS t FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position",
    [db, name],
  )) as any;
  const use = (cols as { c: string; t: string }[]).filter((x) => x.t !== "json");
  const myExpr = use.map((x) => (x.t === "datetime" || x.t === "timestamp" ? `DATE_FORMAT(\`${x.c}\`, '%Y-%m-%d %H:%i:%s.%f')` : `CAST(\`${x.c}\` AS CHAR)`));
  const pgExpr = use.map((x) => (x.t === "datetime" || x.t === "timestamp" ? `to_char("${x.c}", 'YYYY-MM-DD HH24:MI:SS.US')` : `"${x.c}"::text`));
  const [rows] = (await my.query(`SELECT CAST(id AS CHAR) AS k, CONCAT_WS('|', ${myExpr.map((e) => `IFNULL(${e}, '<null>')`).join(", ")}) AS v FROM \`${db}\`.\`${name}\``)) as any;
  const a = new Map<string, string>((rows as { k: string; v: string }[]).map((r) => [r.k, r.v]));
  const r2 = await dst.query<{ k: string; v: string }>(`SELECT id::text AS k, concat_ws('|', ${pgExpr.map((e) => `coalesce(${e}, '<null>')`).join(", ")}) AS v FROM "${targetSchema}"."${name}"`);
  const b = new Map(r2.rows.map((r) => [r.k, r.v]));
  let missing = 0, extra = 0, mismatched = 0;
  const sampleKeys: string[] = [];
  for (const [k, v] of a) {
    const o = b.get(k);
    if (o === undefined) missing++;
    else if (o !== v) mismatched++;
    else continue;
    if (sampleKeys.length < 5) sampleKeys.push(k);
  }
  for (const k of b.keys()) if (!a.has(k)) { extra++; if (sampleKeys.length < 5) sampleKeys.push(k); }
  return { table, sourceRows: a.size, targetRows: b.size, missing, extra, mismatched, sampleKeys };
}

async function compareEverything(src: pg.Pool, my: mysql.Pool, dst: pg.Pool, waitSeconds: number) {
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    const diffs = [
      ...(await Promise.all(PG_TABLES.map((t) => compareTable(src, dst, t, "managed_pg")))),
      ...(await Promise.all(MY_TABLES.map((t) => compareMysqlTable(my, dst, t, "managed_my")))),
    ];
    if (diffs.every(isClean) || Date.now() > deadline) return diffs;
    await sleep(5000);
  }
}

// ---------------------------------------------------------------- main
const minutes = Number(arg("minutes", "2"));
const rate = Number(arg("rate", "3000"));
const src = sourcePool();
const dst = targetPool();
const my = myPool();
let failed = false;
try {
  const login = await api("POST", "/v1/auth/dev-login", { email: `e2e-${Date.now()}@example.com` }, "");
  session = login.token;
  for (const s of ["managed_pg", "managed_my"]) await dst.query(`CREATE SCHEMA IF NOT EXISTS ${s}`);

  const agent = await api("POST", "/v1/agents", { name: "e2e managed agent" });
  console.log(`agent ${agent.agentId} registered; starting agent-managed container`);
  compose(["--profile", "managed", "up", "-d", "--build", "--force-recreate", "--no-deps", "agent-managed"], { LB_AGENT_TOKEN: agent.token });
  await waitFor("agent online", 120, async () => (await api("GET", `/v1/agents/${agent.agentId}`)).status === "online");
  console.log("agent online");

  const conn = (body: object) => api("POST", "/v1/connections", { agentId: agent.agentId, ...body });
  const pgSrc = await conn({ type: "postgres_source", name: "shop (pg)", settings: { host: "postgres-source", database: "shop", user: "lb_replicator", passwordEnv: "PG_SOURCE_PASSWORD", publicationName: "logbridge_pub" } });
  const mySrc = await conn({ type: "mysql_source", name: "shop (mysql)", settings: { host: "mysql-source", user: "lb_replicator", passwordEnv: "MYSQL_SOURCE_PASSWORD", serverId: 5501 } });
  const dstPg = await conn({ type: "postgres_destination", name: "warehouse/managed_pg", settings: { host: "postgres-target", database: "warehouse", user: "postgres", passwordEnv: "PG_TARGET_PASSWORD", schema: "managed_pg" } });
  const dstMy = await conn({ type: "postgres_destination", name: "warehouse/managed_my", settings: { host: "postgres-target", database: "warehouse", user: "postgres", passwordEnv: "PG_TARGET_PASSWORD", schema: "managed_my" } });

  for (const c of [pgSrc, mySrc, dstPg, dstMy]) {
    const r = await api("POST", `/v1/connections/${c.id}/test`);
    await command(r.commandId, `test_connection ${c.name}`);
  }
  for (const c of [pgSrc, mySrc]) {
    const r = await api("GET", `/v1/connections/${c.id}/tables?refresh=true`);
    const res = await command(r.refreshCommandId, `list_tables ${c.name}`);
    const names = (res.data.tables as { table: string }[]).map((t) => t.table);
    for (const t of c === pgSrc ? PG_TABLES : MY_TABLES) if (!names.includes(t)) throw new Error(`${t} not listed: ${names}`);
  }

  const pipe = async (name: string, source: string, dest: string, tables: string[]) => {
    const p = await api("POST", "/v1/pipelines", { name, sourceConnectionId: source, destinationConnectionId: dest, tables: tables.map((table) => ({ table })), options: { batchIntervalSeconds: 2 } });
    await api("POST", `/v1/pipelines/${p.id}/start`);
    return p.id as string;
  };
  const pgPipe = await pipe("e2e postgres", pgSrc.id, dstPg.id, PG_TABLES);
  const myPipe = await pipe("e2e mysql", mySrc.id, dstMy.id, MY_TABLES);

  for (const c of [pgSrc, mySrc]) {
    const r = await api("GET", `/v1/connections/${c.id}/prerequisites?recheck=true`);
    const res = await command(r.recheckCommandId, `check_prerequisites ${c.name}`).catch((e) => ({ ok: false, message: String(e), data: undefined }));
    const bad = ((res.data?.checks ?? []) as { name: string; ok: boolean; detail: string }[]).filter((x) => !x.ok);
    if (bad.length) console.log(`  failing checks: ${bad.map((b) => `${b.name} (${b.detail})`).join("; ")}`);
  }

  for (const id of [pgPipe, myPipe]) {
    await waitFor(`${id} streaming`, 240, async () => {
      const s = await api("GET", `/v1/pipelines/${id}/status`);
      return s.pipeline.status === "streaming" && s.tables.length > 0 && s.tables.every((t: { phase: string }) => t.phase === "streaming");
    });
    console.log(`pipeline ${id} streaming`);
  }

  console.log(`workload: ${rate}/min for ${minutes} min on Postgres + ${Math.round(minutes * 300)} MySQL changes`);
  await Promise.all([runWorkload({ ratePerMinute: rate, seconds: minutes * 60 }), mysqlWorkload(my, Math.round(minutes * 300))]);

  let diffs = await compareEverything(src, my, dst, 180);
  console.table(diffs.map(({ sampleKeys, ...d }) => ({ ...d, sampleKeys: sampleKeys.join(" ") })));
  if (!diffs.every(isClean)) throw new Error("compare after workload failed");

  for (const id of [pgPipe, myPipe]) {
    const v = await api("POST", `/v1/pipelines/${id}/validations`, {});
    await command(v.commandId, `run_validation ${id}`);
    const report = await api("GET", `/v1/pipelines/${id}/validations/latest`);
    console.log(`  validation ${id}: ${report.tables.map((t: any) => `${t.table} ${t.sourceRows}/${t.destinationRows}`).join(", ")}`);
    if (!report.tables.every((t: { match: boolean }) => t.match)) throw new Error("validation mismatch");
  }

  console.log("damaging managed_pg.orders and managed_my.orders, then re-syncing");
  await dst.query("DELETE FROM managed_pg.orders WHERE id % 3 = 0");
  await dst.query("UPDATE managed_my.orders SET status = 'corrupt' WHERE id % 5 = 0");
  await api("POST", `/v1/pipelines/${pgPipe}/resync`, { table: "public.orders" });
  await api("POST", `/v1/pipelines/${myPipe}/resync`, { table: "shop.orders" });
  await Promise.all([runWorkload({ ratePerMinute: rate, seconds: 30 }), mysqlWorkload(my, 100)]);
  diffs = await compareEverything(src, my, dst, 240);
  console.table(diffs.map(({ sampleKeys, ...d }) => ({ ...d, sampleKeys: sampleKeys.join(" ") })));
  if (!diffs.every(isClean)) throw new Error("compare after re-sync failed");

  const errs = [...(await api("GET", `/v1/pipelines/${pgPipe}/errors`)).errors, ...(await api("GET", `/v1/pipelines/${myPipe}/errors`)).errors];
  if (errs.length) console.log(`  agent reported ${errs.length} error(s): ${errs.map((e: any) => e.message).join(" | ").slice(0, 800)}`);
  console.log("MANAGED E2E PASS");
} catch (e) {
  failed = true;
  console.error(e);
  console.log("MANAGED E2E FAIL");
} finally {
  await Promise.all([src.end(), dst.end(), my.end()]);
}
process.exit(failed ? 1 : 0);
