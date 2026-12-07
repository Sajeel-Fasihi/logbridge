/**
 * Mixed insert/update/delete workload against the Postgres source.
 *
 *   pnpm --filter @logbridge/e2e workload --rate 10000 --minutes 30
 *
 * --rate is changes per minute (DoD target: 10,000/min for 30 min). Changes are grouped into small transactions
 * (1-5 statements) so the stream contains multi-row transactions, same-key updates within a batch, and deletes.
 */
import type pg from "pg";
import { arg, sleep, sourcePool } from "./db.ts";

export interface WorkloadStats {
  inserts: number;
  updates: number;
  deletes: number;
  errors: number;
}

const rnd = (n: number) => Math.floor(Math.random() * n);

async function oneChange(client: pg.PoolClient, stats: WorkloadStats, maxOrderId: () => number, maxCustomerId: () => number) {
  const p = Math.random();
  if (p < 0.4) {
    await client.query(
      `INSERT INTO public.orders (customer_id, product_id, quantity, amount, status)
       VALUES ($1, $2, $3, round((random() * 900 + 10)::numeric, 2), 'new')`,
      [1 + rnd(maxCustomerId()), 1 + rnd(200), 1 + rnd(5)],
    );
    stats.inserts++;
  } else if (p < 0.5) {
    await client.query(
      `INSERT INTO public.customers (email, full_name, country) VALUES ($1, $2, $3)`,
      [`wl-${Date.now()}-${rnd(1e9)}@example.com`, `Workload ${rnd(1e6)}`, ["US", "GB", "DE", "PK", "IN"][rnd(5)]],
    );
    stats.inserts++;
  } else if (p < 0.8) {
    await client.query(
      `UPDATE public.orders SET status = $2, quantity = quantity % 5 + 1, updated_at = now() WHERE id = $1`,
      [1 + rnd(maxOrderId()), ["paid", "shipped", "cancelled", "returned"][rnd(4)]],
    );
    stats.updates++;
  } else if (p < 0.88) {
    await client.query(`UPDATE public.products SET price = round((random() * 495 + 5)::numeric, 2), updated_at = now() WHERE id = $1`, [
      1 + rnd(200),
    ]);
    stats.updates++;
  } else {
    await client.query(`DELETE FROM public.orders WHERE id = $1`, [1 + rnd(maxOrderId())]);
    stats.deletes++;
  }
}

export async function runWorkload(opts: { ratePerMinute: number; seconds: number; signal?: AbortSignal; log?: boolean }): Promise<WorkloadStats> {
  const pool = sourcePool();
  const stats: WorkloadStats = { inserts: 0, updates: 0, deletes: 0, errors: 0 };
  let maxOrder = Number((await pool.query("SELECT coalesce(max(id), 1) AS m FROM public.orders")).rows[0].m);
  let maxCustomer = Number((await pool.query("SELECT coalesce(max(id), 1) AS m FROM public.customers")).rows[0].m);
  const refresh = setInterval(async () => {
    try {
      maxOrder = Number((await pool.query("SELECT coalesce(max(id), 1) AS m FROM public.orders")).rows[0].m);
      maxCustomer = Number((await pool.query("SELECT coalesce(max(id), 1) AS m FROM public.customers")).rows[0].m);
    } catch {
      /* transient */
    }
  }, 5000);

  const tickMs = 100;
  const perTick = opts.ratePerMinute / 60 / (1000 / tickMs);
  let carry = 0;
  const end = Date.now() + opts.seconds * 1000;
  let lastLog = Date.now();
  const inflight = new Set<Promise<void>>();

  while (Date.now() < end && !opts.signal?.aborted) {
    const tickStart = Date.now();
    carry += perTick;
    let n = Math.floor(carry);
    carry -= n;
    while (n > 0) {
      const size = Math.min(n, 1 + rnd(5));
      n -= size;
      const p = (async () => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          for (let i = 0; i < size; i++) await oneChange(client, stats, () => maxOrder, () => maxCustomer);
          await client.query("COMMIT");
        } catch {
          stats.errors++;
          await client.query("ROLLBACK").catch(() => {});
        } finally {
          client.release();
        }
      })();
      inflight.add(p);
      p.finally(() => inflight.delete(p));
      if (inflight.size >= 8) await Promise.race(inflight);
    }
    if (opts.log && Date.now() - lastLog > 10_000) {
      lastLog = Date.now();
      console.log(`[workload] ${JSON.stringify(stats)}`);
    }
    await sleep(Math.max(0, tickMs - (Date.now() - tickStart)));
  }
  await Promise.all(inflight);
  clearInterval(refresh);
  await pool.end();
  return stats;
}

if (process.argv[1]?.endsWith("workload.ts")) {
  const rate = Number(arg("rate", "10000"));
  const minutes = Number(arg("minutes", "1"));
  console.log(`[workload] ${rate} changes/min for ${minutes} min`);
  const stats = await runWorkload({ ratePerMinute: rate, seconds: minutes * 60, log: true });
  console.log(`[workload] done ${JSON.stringify(stats)}`);
}
