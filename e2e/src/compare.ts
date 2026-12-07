/**
 * Full compare of source vs destination: for every table, hash each row (shared, non-hidden columns, as text) on
 * both sides and diff by primary key. Reports missing, extra and mismatched rows, never row values.
 *
 *   pnpm --filter @logbridge/e2e compare [--tables public.orders,public.customers] [--wait 180]
 *
 * --wait N re-runs the compare until it matches or N seconds pass (the agent flushes every batch interval).
 */
import type pg from "pg";
import { arg, sleep, sourcePool, targetPool } from "./db.ts";

export interface TableDiff {
  table: string;
  sourceRows: number;
  targetRows: number;
  missing: number;
  extra: number;
  mismatched: number;
  sampleKeys: string[];
}

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

async function columns(pool: pg.Pool, schema: string, table: string): Promise<string[]> {
  const r = await pool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
    [schema, table],
  );
  return r.rows.map((x) => x.column_name).filter((c) => !c.startsWith("_lb_"));
}

async function primaryKey(pool: pg.Pool, schema: string, table: string): Promise<string[]> {
  const r = await pool.query<{ attname: string }>(
    `SELECT a.attname FROM pg_index i
     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
     WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY array_position(i.indkey, a.attnum)`,
    [`${quote(schema)}.${quote(table)}`],
  );
  return r.rows.map((x) => x.attname);
}

async function rowHashes(pool: pg.Pool, fq: string, pk: string[], cols: string[], where = ""): Promise<Map<string, string>> {
  const key = pk.map((c) => `${quote(c)}::text`).join(` || '|' || `);
  const body = cols.map((c) => `coalesce(${quote(c)}::text, '<null>')`).join(` || '\u0001' || `);
  const r = await pool.query<{ k: string; h: string }>(`SELECT ${key} AS k, md5(${body}) AS h FROM ${fq} ${where}`);
  return new Map(r.rows.map((x) => [x.k, x.h]));
}

export async function compareTable(src: pg.Pool, dst: pg.Pool, table: string, targetSchema = "public"): Promise<TableDiff> {
  const [schema, name] = table.split(".") as [string, string];
  const pk = await primaryKey(src, schema, name);
  const srcCols = await columns(src, schema, name);
  const dstCols = new Set(await columns(dst, targetSchema, name));
  const shared = srcCols.filter((c) => dstCols.has(c));
  if (dstCols.size === 0) {
    const n = Number((await src.query(`SELECT count(*) FROM ${quote(schema)}.${quote(name)}`)).rows[0].count);
    return { table, sourceRows: n, targetRows: 0, missing: n, extra: 0, mismatched: 0, sampleKeys: [] };
  }
  const softDelete = (await dst.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = '_lb_deleted'`,
    [targetSchema, name],
  )).rowCount;
  const [a, b] = await Promise.all([
    rowHashes(src, `${quote(schema)}.${quote(name)}`, pk, shared),
    rowHashes(dst, `${quote(targetSchema)}.${quote(name)}`, pk, shared, softDelete ? "WHERE NOT _lb_deleted" : ""),
  ]);
  let missing = 0, extra = 0, mismatched = 0;
  const sampleKeys: string[] = [];
  for (const [k, h] of a) {
    const other = b.get(k);
    if (other === undefined) missing++;
    else if (other !== h) mismatched++;
    else continue;
    if (sampleKeys.length < 5) sampleKeys.push(k);
  }
  for (const k of b.keys()) {
    if (!a.has(k)) {
      extra++;
      if (sampleKeys.length < 5) sampleKeys.push(k);
    }
  }
  return { table, sourceRows: a.size, targetRows: b.size, missing, extra, mismatched, sampleKeys };
}

export async function compareAll(tables: string[]): Promise<TableDiff[]> {
  const src = sourcePool();
  const dst = targetPool();
  try {
    return await Promise.all(tables.map((t) => compareTable(src, dst, t)));
  } finally {
    await Promise.all([src.end(), dst.end()]);
  }
}

export const isClean = (d: TableDiff) => d.missing === 0 && d.extra === 0 && d.mismatched === 0;

export async function compareUntilClean(tables: string[], waitSeconds: number): Promise<TableDiff[]> {
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    const diffs = await compareAll(tables);
    if (diffs.every(isClean) || Date.now() > deadline) return diffs;
    await sleep(5000);
  }
}

export const DEFAULT_TABLES = ["public.customers", "public.products", "public.orders"];

if (process.argv[1]?.endsWith("compare.ts")) {
  const tables = arg("tables", DEFAULT_TABLES.join(",")).split(",");
  const wait = Number(arg("wait", "0"));
  const diffs = await compareUntilClean(tables, wait);
  console.table(diffs.map(({ sampleKeys, ...d }) => ({ ...d, sampleKeys: sampleKeys.join(" ") })));
  const ok = diffs.every(isClean);
  console.log(ok ? "COMPARE PASS" : "COMPARE FAIL");
  process.exit(ok ? 0 : 1);
}
