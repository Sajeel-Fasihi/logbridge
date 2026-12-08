import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { CheckCircle2, RefreshCw, Trash2, XCircle } from "lucide-react";
import { useState } from "react";
import { CommandResult } from "@/components/command-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CodeBlock, EmptyState, ErrorNotice, PageHeader, Spinner } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";
import { isSource, typeLabel } from "@/lib/connection-types";
import { useCommand } from "@/lib/hooks";
import { formatNumber, timeAgo } from "@/lib/utils";

function flatten(obj: unknown, prefix = ""): [string, string][] {
  if (obj === null || typeof obj !== "object") return [[prefix, String(obj)]];
  return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k));
}

export function ConnectionDetailPage() {
  const { connectionId } = useParams({ from: "/app/connections/$connectionId" });
  const qc = useQueryClient();
  const navigate = useNavigate();
  const conn = useQuery({ queryKey: ["connection", connectionId], queryFn: () => api.connection(connectionId) });
  const [testCmd, setTestCmd] = useState<string>();
  const test = useMutation({ mutationFn: () => api.testConnection(connectionId), onSuccess: (r) => setTestCmd(r.commandId) });
  const testStatus = useCommand(testCmd, () => void qc.invalidateQueries({ queryKey: ["connection", connectionId] }));
  const remove = useMutation({
    mutationFn: () => api.deleteConnection(connectionId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["connections"] });
      void navigate({ to: "/connections" });
    },
  });

  if (conn.isLoading) return <Spinner />;
  if (conn.error || !conn.data) return <ErrorNotice error={conn.error ?? new Error("Not found")} />;
  const c = conn.data;

  return (
    <>
      <PageHeader
        title={c.name}
        description={<span className="flex items-center gap-2"><Badge tone={isSource(c.type) ? "blue" : "gray"}>{typeLabel(c.type)}</Badge><span className="font-mono text-xs">{c.id}</span></span>}
        actions={
          <>
            <Button variant="secondary" onClick={() => test.mutate()} disabled={test.isPending || testStatus.data?.status === "pending" || testStatus.data?.status === "sent"}>
              Test connection
            </Button>
            <Button variant="ghost" aria-label="Delete connection" onClick={() => { if (confirm(`Delete connection "${c.name}"?`)) remove.mutate(); }}>
              <Trash2 className="size-4" />
            </Button>
          </>
        }
      />
      <div className="space-y-6">
        {(testCmd || c.lastTest || test.error || remove.error) && (
          <Card>
            <CardBody className="space-y-2">
              {testCmd ? <CommandResult command={testStatus.data} /> : c.lastTest ? (
                <p className="text-sm text-slate-600">
                  Last test {timeAgo(c.lastTest.at)}: <span className={c.lastTest.ok ? "text-emerald-700" : "text-red-700"}>{c.lastTest.ok ? "OK" : "failed"}</span>
                  {c.lastTest.message ? ` · ${c.lastTest.message}` : ""}
                </p>
              ) : null}
              <ErrorNotice error={test.error ?? remove.error} />
            </CardBody>
          </Card>
        )}

        <Card>
          <CardHeader title="Settings" description="Non-secret settings only. Fields ending in Env name environment variables on the agent host." />
          <CardBody>
            <dl className="grid grid-cols-1 gap-x-8 gap-y-2 text-sm md:grid-cols-2">
              {flatten(c.settings).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 border-b border-slate-100 py-1">
                  <dt className="text-slate-500">{k}</dt>
                  <dd className="font-mono text-xs text-slate-800">{v}</dd>
                </div>
              ))}
            </dl>
          </CardBody>
        </Card>

        {isSource(c.type) ? (
          <>
            <Prerequisites connectionId={connectionId} />
            <SourceTables connectionId={connectionId} />
          </>
        ) : null}
      </div>
    </>
  );
}

function Prerequisites({ connectionId }: { connectionId: string }) {
  const qc = useQueryClient();
  const pre = useQuery({ queryKey: ["prerequisites", connectionId], queryFn: () => api.prerequisites(connectionId) });
  const [cmd, setCmd] = useState<string>();
  const recheck = useMutation({ mutationFn: () => api.prerequisites(connectionId, true), onSuccess: (r) => setCmd(r.recheckCommandId) });
  const status = useCommand(cmd, () => void qc.invalidateQueries({ queryKey: ["prerequisites", connectionId] }));
  const last = pre.data?.lastCheck;
  return (
    <Card>
      <CardHeader
        title="Source prerequisites"
        description="Run this SQL once as an administrator, then re-check. Logbridge never needs superuser."
        actions={<Button variant="secondary" size="sm" onClick={() => recheck.mutate()} disabled={recheck.isPending}><RefreshCw className="size-3.5" /> Re-check</Button>}
      />
      <CardBody className="space-y-4">
        {cmd ? <CommandResult command={status.data} /> : null}
        <ErrorNotice error={pre.error ?? recheck.error} />
        {last ? (
          <div>
            <p className="mb-2 text-sm text-slate-600">
              Last check {timeAgo(last.at)}: {last.ok ? <span className="text-emerald-700">all checks passed</span> : <span className="text-red-700">action needed</span>}
            </p>
            <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
              {last.checks.map((ch) => (
                <li key={ch.name} className="flex items-start gap-2 px-3 py-2 text-sm">
                  {ch.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-red-600" />}
                  <div className="min-w-0">
                    <p>{ch.detail}</p>
                    {!ch.ok && ch.fixSql ? <code className="mt-1 block font-mono text-xs text-slate-600">{ch.fixSql}</code> : null}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-sm text-slate-500">Not checked yet.</p>
        )}
        {pre.data ? <CodeBlock code={pre.data.sql} /> : null}
      </CardBody>
    </Card>
  );
}

function SourceTables({ connectionId }: { connectionId: string }) {
  const qc = useQueryClient();
  const tables = useQuery({ queryKey: ["source-tables", connectionId], queryFn: () => api.sourceTables(connectionId) });
  const [cmd, setCmd] = useState<string>();
  const refresh = useMutation({ mutationFn: () => api.sourceTables(connectionId, true), onSuccess: (r) => setCmd(r.refreshCommandId) });
  const status = useCommand(cmd ?? tables.data?.refreshCommandId, () => void qc.invalidateQueries({ queryKey: ["source-tables", connectionId] }));
  return (
    <Card>
      <CardHeader
        title="Source tables"
        description={tables.data?.listedAt ? `Listed by the agent ${timeAgo(tables.data.listedAt)}. Names and estimates only, never row data.` : "Listed by the agent. Names and estimates only, never row data."}
        actions={<Button variant="secondary" size="sm" onClick={() => refresh.mutate()} disabled={refresh.isPending}><RefreshCw className="size-3.5" /> Refresh</Button>}
      />
      {status.data && status.data.status !== "done" ? <CardBody><CommandResult command={status.data} /></CardBody> : null}
      {!tables.data?.tables.length ? (
        <EmptyState title={tables.isLoading ? "Loading…" : "No tables listed yet"}>The agent lists tables on its next sync.</EmptyState>
      ) : (
        <Table>
          <THead><tr><TH>Table</TH><TH>Rows (estimate)</TH><TH>Primary key</TH><TH>Columns</TH></tr></THead>
          <TBody>
            {tables.data.tables.map((t) => (
              <TR key={t.table}>
                <TD className="font-mono text-xs">{t.table}</TD>
                <TD>{formatNumber(t.rowEstimate)}</TD>
                <TD>{t.hasPrimaryKey ? <Badge tone="green">yes</Badge> : <Badge tone="red">missing</Badge>}</TD>
                <TD className="text-xs text-slate-500">{t.columns.map((col) => col.name).join(", ")}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}
