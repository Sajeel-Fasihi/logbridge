import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Pause, Play, Plus, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { CommandResult } from "@/components/command-status";
import { ErrorList } from "@/components/error-list";
import { LagChart } from "@/components/lag-chart";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState, ErrorNotice, Notice, PageHeader, Spinner, Stat } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";
import { useCommand } from "@/lib/hooks";
import type { PipelineStatusView } from "@/lib/types";
import { formatLag, formatNumber, timeAgo } from "@/lib/utils";

export function PipelineDetailPage() {
  const { pipelineId } = useParams({ from: "/app/pipelines/$pipelineId" });
  const qc = useQueryClient();
  const navigate = useNavigate();
  const status = useQuery({ queryKey: ["pipeline-status", pipelineId], queryFn: () => api.pipelineStatus(pipelineId), refetchInterval: 5000 });
  const metrics = useQuery({ queryKey: ["pipeline-metrics", pipelineId], queryFn: () => api.pipelineMetrics(pipelineId), refetchInterval: 15_000 });
  const conns = useQuery({ queryKey: ["connections"], queryFn: api.connections });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["pipeline-status", pipelineId] });
    void qc.invalidateQueries({ queryKey: ["pipelines"] });
  };
  const action = useMutation({
    mutationFn: (a: "start" | "pause" | "resume") => (a === "start" ? api.startPipeline(pipelineId) : a === "pause" ? api.pausePipeline(pipelineId) : api.resumePipeline(pipelineId)),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api.deletePipeline(pipelineId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["pipelines"] });
      void navigate({ to: "/pipelines" });
    },
  });

  if (status.isLoading) return <Spinner />;
  if (status.error || !status.data) return <ErrorNotice error={status.error ?? new Error("Not found")} />;
  const s = status.data;
  const p = s.pipeline;
  const connName = (id: string) => conns.data?.find((c) => c.id === id)?.name ?? id;

  return (
    <>
      <PageHeader
        title={p.name}
        description={<span>{connName(p.sourceConnectionId)} → {connName(p.destinationConnectionId)} · <span className="font-mono text-xs">{p.id}</span></span>}
        actions={
          <>
            {p.desiredState === "draft" ? <Button onClick={() => action.mutate("start")} disabled={action.isPending}><Play className="size-4" /> Start</Button> : null}
            {p.desiredState === "running" ? <Button variant="secondary" onClick={() => action.mutate("pause")} disabled={action.isPending}><Pause className="size-4" /> Pause</Button> : null}
            {p.desiredState === "paused" ? <Button onClick={() => action.mutate("resume")} disabled={action.isPending}><Play className="size-4" /> Resume</Button> : null}
            <Button
              variant="ghost"
              aria-label="Delete pipeline"
              onClick={() => { if (confirm(`Delete pipeline "${p.name}"? Destination tables are kept. On Postgres, drop the replication slot lb_${p.id.toLowerCase()} afterwards if unused.`)) remove.mutate(); }}
            >
              <Trash2 className="size-4" />
            </Button>
          </>
        }
      />
      <div className="space-y-6">
        <ErrorNotice error={action.error ?? remove.error} />
        {p.statusMessage ? <Notice tone={p.status === "error" ? "warn" : "info"}>{p.statusMessage}</Notice> : null}
        {s.agent && s.agent.status !== "online" && p.desiredState !== "draft" ? (
          <Notice tone="warn">Agent "{s.agent.name}" is {s.agent.status} (last heartbeat {timeAgo(s.agent.lastHeartbeatAt)}). Changes are not being applied.</Notice>
        ) : null}

        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat label="Status" value={<StatusBadge status={p.status} />} hint={`desired: ${p.desiredState}`} />
          <Stat label="Lag" value={formatLag(s.lagSeconds)} hint={s.metricsAt ? `reported ${timeAgo(s.metricsAt)}` : undefined} />
          <Stat label="Throughput" value={s.rowsPerMinute == null ? "–" : `${formatNumber(s.rowsPerMinute)}/min`} />
          <Stat label="Agent" value={s.agent ? <StatusBadge status={s.agent.status} /> : "–"} hint={s.agent?.name} />
        </div>

        <Card>
          <CardHeader title="Lag and throughput" description="Last hour" />
          <CardBody>{metrics.data ? <LagChart metrics={metrics.data} /> : <Spinner />}</CardBody>
        </Card>

        <TablesCard s={s} onChange={refresh} />
        <ValidationCard pipelineId={pipelineId} />

        <Card>
          <CardHeader title="Recent errors" description="Values are masked by the agent; row data never leaves your network." />
          <ErrorList errors={s.recentErrors} />
        </Card>
      </div>
    </>
  );
}

function TablesCard({ s, onChange }: { s: PipelineStatusView; onChange: () => void }) {
  const p = s.pipeline;
  const [resyncCmd, setResyncCmd] = useState<string>();
  const [adding, setAdding] = useState(false);
  const cmd = useCommand(resyncCmd, onChange);
  const resync = useMutation({
    mutationFn: (table: string) => api.resyncTable(p.id, table),
    onSuccess: (r) => { setResyncCmd(r.commandId); onChange(); },
  });
  const byTable = new Map(s.tables.map((t) => [t.table, t]));
  return (
    <Card>
      <CardHeader
        title="Tables"
        description={`${p.tables.length} table(s)`}
        actions={<Button variant="secondary" size="sm" onClick={() => setAdding(!adding)}><Plus className="size-3.5" /> Add tables</Button>}
      />
      {adding ? <AddTables pipelineId={p.id} sourceId={p.sourceConnectionId} existing={p.tables.map((t) => t.table)} onDone={() => { setAdding(false); onChange(); }} /> : null}
      {resyncCmd || resync.error ? (
        <CardBody className="space-y-2 border-b border-slate-100">
          <CommandResult command={cmd.data} />
          <ErrorNotice error={resync.error} />
        </CardBody>
      ) : null}
      <Table>
        <THead>
          <tr><TH>Table</TH><TH>Phase</TH><TH>Snapshot</TH><TH>Last applied</TH><TH>Message</TH><TH /></tr>
        </THead>
        <TBody>
          {p.tables.map((sel) => {
            const t = byTable.get(sel.table);
            const est = t?.snapshotRowsEstimate;
            const done = t?.snapshotRowsDone ?? 0;
            const pct = est ? Math.min(100, Math.round((done / est) * 100)) : null;
            return (
              <TR key={sel.table}>
                <TD className="font-mono text-xs">
                  {sel.table}
                  {sel.excludeColumns?.length ? <Badge tone="amber" className="ml-2">−{sel.excludeColumns.length} cols</Badge> : null}
                </TD>
                <TD><StatusBadge status={t?.phase ?? "pending"} /></TD>
                <TD className="min-w-40">
                  {t?.phase === "snapshotting" || t?.phase === "resyncing" ? (
                    <div>
                      <div className="h-1.5 w-full overflow-hidden rounded bg-slate-100">
                        <div className="h-full bg-brand-500" style={{ width: `${pct ?? 5}%` }} />
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">{formatNumber(done)}{est ? ` / ${formatNumber(est)}` : ""} rows</p>
                    </div>
                  ) : (
                    <span className="text-xs text-slate-500">{done ? `${formatNumber(done)} rows` : "–"}</span>
                  )}
                </TD>
                <TD className="text-xs text-slate-500">{timeAgo(t?.lastAppliedAt)}</TD>
                <TD className="max-w-xs truncate text-xs text-slate-500" title={t?.message}>{t?.message ?? ""}</TD>
                <TD className="text-right">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={p.desiredState !== "running" || resync.isPending}
                    title={p.desiredState !== "running" ? "Start the pipeline first" : "Empty and reload this table"}
                    onClick={() => {
                      if (confirm(`Re-sync ${sel.table}?\n\nThe destination table is emptied and reloaded from the source while streaming continues. Queries against it will see partial data until the reload finishes.`)) resync.mutate(sel.table);
                    }}
                  >
                    <RotateCcw className="size-3.5" /> Re-sync
                  </Button>
                </TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
    </Card>
  );
}

function AddTables({ pipelineId, sourceId, existing, onDone }: { pipelineId: string; sourceId: string; existing: string[]; onDone: () => void }) {
  const tables = useQuery({ queryKey: ["source-tables", sourceId], queryFn: () => api.sourceTables(sourceId) });
  const [pick, setPick] = useState<string[]>([]);
  const add = useMutation({
    mutationFn: () => api.addTables(pipelineId, pick),
    onSuccess: onDone,
  });
  const candidates = tables.data?.tables.filter((t) => !existing.includes(t.table)) ?? [];
  return (
    <CardBody className="space-y-3 border-b border-slate-100 bg-slate-50/60">
      {!candidates.length ? (
        <p className="text-sm text-slate-500">{tables.isLoading ? "Loading…" : "Every listed source table is already in this pipeline. Refresh the list on the source connection if a table is missing."}</p>
      ) : (
        <div className="grid grid-cols-1 gap-1 md:grid-cols-3">
          {candidates.map((t) => (
            <label key={t.table} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-brand-600"
                disabled={!t.hasPrimaryKey}
                checked={pick.includes(t.table)}
                onChange={(e) => setPick(e.target.checked ? [...pick, t.table] : pick.filter((x) => x !== t.table))}
              />
              <span className="font-mono text-xs">{t.table}</span>
              {!t.hasPrimaryKey ? <Badge tone="red">no PK</Badge> : null}
            </label>
          ))}
        </div>
      )}
      <ErrorNotice error={add.error} />
      <div className="flex gap-2">
        <Button size="sm" disabled={!pick.length || add.isPending} onClick={() => add.mutate()}>Add {pick.length || ""} table(s)</Button>
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
      <p className="text-xs text-slate-500">New tables are snapshotted while the existing tables keep streaming.</p>
    </CardBody>
  );
}


function ValidationCard({ pipelineId }: { pipelineId: string }) {
  const qc = useQueryClient();
  const report = useQuery({
    queryKey: ["validation", pipelineId],
    queryFn: () => api.latestValidation(pipelineId),
    refetchInterval: (q) => (q.state.data?.status === "pending" ? 3000 : false),
  });
  const run = useMutation({
    mutationFn: () => api.runValidation(pipelineId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["validation", pipelineId] }),
  });
  const r = report.data;
  return (
    <Card>
      <CardHeader
        title="Validation"
        description="Row counts per table, source vs destination. Run it when lag is near zero."
        actions={<Button variant="secondary" size="sm" onClick={() => run.mutate()} disabled={run.isPending || r?.status === "pending"}><ShieldCheck className="size-3.5" /> Run validation</Button>}
      />
      <ErrorNotice error={run.error ?? report.error} />
      {!r ? (
        <EmptyState title="No validation has run yet" />
      ) : (
        <>
          <CardBody className="flex items-center gap-3 text-sm">
            <StatusBadge status={r.status} />
            <span className="text-slate-600">{r.status === "pending" ? "Waiting for the agent…" : r.message ?? ""}</span>
            <span className="ml-auto text-xs text-slate-500">{timeAgo(r.completedAt ?? r.at)}</span>
          </CardBody>
          {r.tables?.length ? (
            <Table>
              <THead><tr><TH>Table</TH><TH>Source rows</TH><TH>Destination rows</TH><TH>Result</TH></tr></THead>
              <TBody>
                {r.tables.map((t) => (
                  <TR key={t.table}>
                    <TD className="font-mono text-xs">{t.table}</TD>
                    <TD>{formatNumber(t.sourceRows)}</TD>
                    <TD>{formatNumber(t.destinationRows)}</TD>
                    <TD>{t.match ? <Badge tone="green">match</Badge> : <Badge tone="red">differs{t.message ? `: ${t.message}` : ""}</Badge>}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : null}
        </>
      )}
    </Card>
  );
}
