/**
 * Crash test (DoD: "killing the agent mid-batch then restarting: zero missing or duplicate rows").
 * Runs the workload, SIGKILLs the agent container several times at random moments (so some kills land while a
 * flush is being applied), restarts it, then waits for the destination to converge and runs a full compare.
 *
 *   pnpm --filter @logbridge/e2e kill-test --minutes 3 --kills 4 --rate 6000
 */
import { execFileSync } from "node:child_process";
import { compareUntilClean, DEFAULT_TABLES, isClean } from "./compare.ts";
import { arg, sleep } from "./db.ts";
import { runWorkload } from "./workload.ts";

const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], { stdio: "pipe" }).toString();

const minutes = Number(arg("minutes", "3"));
const kills = Number(arg("kills", "4"));
const rate = Number(arg("rate", "6000"));
const waitSeconds = Number(arg("wait", "240"));

console.log(`[kill-test] workload ${rate}/min for ${minutes} min, ${kills} SIGKILLs`);
const workload = runWorkload({ ratePerMinute: rate, seconds: minutes * 60, log: true });

const window = (minutes * 60 * 1000) / (kills + 1);
for (let i = 1; i <= kills; i++) {
  await sleep(window * 0.5 + Math.random() * window);
  console.log(`[kill-test] kill ${i}/${kills}`);
  compose("kill", "-s", "SIGKILL", "agent");
  await sleep(2000 + Math.random() * 3000);
  compose("start", "agent");
}

const stats = await workload;
console.log(`[kill-test] workload finished ${JSON.stringify(stats)}; waiting up to ${waitSeconds}s to converge`);
const diffs = await compareUntilClean(DEFAULT_TABLES, waitSeconds);
console.table(diffs.map(({ sampleKeys, ...d }) => ({ ...d, sampleKeys: sampleKeys.join(" ") })));
const ok = diffs.every(isClean);
console.log(ok ? "KILL TEST PASS" : "KILL TEST FAIL");
process.exit(ok ? 0 : 1);
