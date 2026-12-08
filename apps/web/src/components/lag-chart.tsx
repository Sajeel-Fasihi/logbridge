import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { MetricPoint } from "@/lib/types";
import { formatLag, formatNumber } from "@/lib/utils";

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function LagChart({ metrics }: { metrics: Omit<MetricPoint, "pipelineId">[] }) {
  if (!metrics.length) return <p className="py-10 text-center text-sm text-slate-500">No metrics yet. The agent reports every 15 s once the pipeline runs.</p>;
  const data = metrics.map((m) => ({ at: m.at, lag: m.lagSeconds, rows: m.rowsPerMinute }));
  return (
    <div className="h-56" role="img" aria-label="Replication lag and throughput over the last hour">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#e2e8f0" vertical={false} />
          <XAxis dataKey="at" tickFormatter={time} tick={{ fontSize: 11, fill: "#64748b" }} minTickGap={40} />
          <YAxis yAxisId="lag" tick={{ fontSize: 11, fill: "#64748b" }} width={44} tickFormatter={(v: number) => `${v}s`} />
          <YAxis yAxisId="rows" orientation="right" tick={{ fontSize: 11, fill: "#64748b" }} width={56} tickFormatter={(v: number) => formatNumber(v)} />
          <Tooltip
            labelFormatter={(v) => new Date(String(v)).toLocaleTimeString()}
            formatter={(v, name) => (name === "lag" ? [formatLag(Number(v)), "Lag"] : [`${formatNumber(Number(v))}/min`, "Rows"])}
          />
          <Line yAxisId="lag" type="monotone" dataKey="lag" stroke="#1f57c9" strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line yAxisId="rows" type="monotone" dataKey="rows" stroke="#94a3b8" strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
