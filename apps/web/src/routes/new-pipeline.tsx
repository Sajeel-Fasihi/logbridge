import { PipelineInput } from "@logbridge/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { CommandResult } from "@/components/command-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { ErrorNotice, Notice, PageHeader } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { isSource, typeLabel } from "@/lib/connection-types";
import { useCommand } from "@/lib/hooks";
import { cn, formatNumber } from "@/lib/utils";

const STEPS = ["Source & destination", "Tables & columns", "Options", "Review"] as const;

interface Options {
  batchIntervalSeconds: number;
  maxEventsPerBatch: number;
  deleteMode: "hard" | "soft";
  changeHistory: boolean;
  createMissingTables: boolean;
  snapshotMode: "initial" | "no_data";
}

export function NewPipelinePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const conns = useQuery({ queryKey: ["connections"], queryFn: api.connections });
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [destId, setDestId] = useState("");
  /** table -> excluded columns */
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [options, setOptions] = useState<Options>({ batchIntervalSeconds: 30, maxEventsPerBatch: 50_000, deleteMode: "hard", changeHistory: false, createMissingTables: true, snapshotMode: "initial" });
  const [startNow, setStartNow] = useState(true);

  const sources = conns.data?.filter((c) => isSource(c.type)) ?? [];
  const dests = conns.data?.filter((c) => !isSource(c.type)) ?? [];
  const src = sourceId || sources[0]?.id || "";
  const dst = destId || dests[0]?.id || "";

  const tables = useQuery({ queryKey: ["source-tables", src], queryFn: () => api.sourceTables(src), enabled: !!src && step >= 1 });
  const listing = useCommand(tables.data?.refreshCommandId, () => void qc.invalidateQueries({ queryKey: ["source-tables", src] }));

  const input = useMemo(
    () => ({
      name,
      sourceConnectionId: src,
      destinationConnectionId: dst,
      tables: Object.entries(selected).map(([table, excl]) => (excl.length ? { table, excludeColumns: excl } : { table })),
      options,
    }),
    [name, src, dst, selected, options],
  );
  const parsed = PipelineInput.safeParse(input);

  const create = useMutation({
    mutationFn: async () => {
      const p = await api.createPipeline(input);
      if (startNow) await api.startPipeline(p.id);
      return p;
    },
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ["pipelines"] });
      void navigate({ to: "/pipelines/$pipelineId", params: { pipelineId: p.id } });
    },
  });

  const canNext = [
    !!name.trim() && !!src && !!dst,
    Object.keys(selected).length > 0,
    true,
    parsed.success,
  ][step];

  if (conns.data && (!sources.length || !dests.length)) {
    return (
      <>
        <PageHeader title="New pipeline" />
        <Notice tone="warn">
          You need at least one source and one destination connection. <Link to="/connections/new" className="font-medium underline">Create a connection</Link>.
        </Notice>
      </>
    );
  }

  return (
    <>
      <PageHeader title="New pipeline" description="Pipelines are created as drafts; start it now or later." />
      <ol className="mb-6 flex gap-2">
        {STEPS.map((s, i) => (
          <li key={s} className={cn("flex-1 rounded-md border px-3 py-2 text-sm", i === step ? "border-brand-500 bg-brand-50 font-medium text-brand-700" : i < step ? "border-slate-200 bg-white text-slate-700" : "border-slate-200 bg-slate-50 text-slate-400")}>
            <span className="mr-1.5 text-xs">{i + 1}</span>{s}
          </li>
        ))}
      </ol>

      <Card>
        {step === 0 ? (
          <>
            <CardHeader title="Source & destination" />
            <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="Pipeline name" className="md:col-span-2">
                {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="shop-to-warehouse" />}
              </Field>
              <Field label="Source">
                {(id) => (
                  <Select id={id} value={src} onChange={(e) => { setSourceId(e.target.value); setSelected({}); }}>
                    {sources.map((c) => <option key={c.id} value={c.id}>{c.name} · {typeLabel(c.type)}</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Destination">
                {(id) => (
                  <Select id={id} value={dst} onChange={(e) => setDestId(e.target.value)}>
                    {dests.map((c) => <option key={c.id} value={c.id}>{c.name} · {typeLabel(c.type)}</option>)}
                  </Select>
                )}
              </Field>
            </CardBody>
          </>
        ) : step === 1 ? (
          <>
            <CardHeader
              title="Tables & columns"
              description="Tables need a primary key. Expand a table to exclude columns (primary key columns always replicate)."
              actions={<Button variant="secondary" size="sm" onClick={() => void api.sourceTables(src, true).then(() => qc.invalidateQueries({ queryKey: ["source-tables", src] }))}>Refresh list</Button>}
            />
            <CardBody className="space-y-2">
              {listing.data && listing.data.status !== "done" ? <CommandResult command={listing.data} /> : null}
              <ErrorNotice error={tables.error} />
              {tables.data && !tables.data.tables.length ? <p className="text-sm text-slate-500">No tables listed yet. The agent lists them on its next sync.</p> : null}
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {tables.data?.tables.map((t) => {
                  const on = t.table in selected;
                  return (
                    <li key={t.table} className="px-3 py-2">
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          aria-label={`Replicate ${t.table}`}
                          className="size-4 accent-brand-600"
                          disabled={!t.hasPrimaryKey}
                          checked={on}
                          onChange={(e) => {
                            const next = { ...selected };
                            if (e.target.checked) next[t.table] = [];
                            else delete next[t.table];
                            setSelected(next);
                          }}
                        />
                        <span className="font-mono text-sm">{t.table}</span>
                        <span className="text-xs text-slate-500">~{formatNumber(t.rowEstimate)} rows · {t.columns.length} columns</span>
                        {!t.hasPrimaryKey ? <Badge tone="red">no primary key</Badge> : null}
                        {on && selected[t.table]!.length ? <Badge tone="amber">{selected[t.table]!.length} excluded</Badge> : null}
                        {on ? (
                          <Button variant="link" size="sm" className="ml-auto" onClick={() => setExpanded(expanded === t.table ? null : t.table)}>
                            {expanded === t.table ? "Hide columns" : "Columns"}
                          </Button>
                        ) : null}
                      </div>
                      {on && expanded === t.table ? (
                        <div className="mt-2 grid grid-cols-2 gap-1 pl-7 md:grid-cols-4">
                          {t.columns.map((col) => (
                            <label key={col.name} className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                className="size-3.5 accent-brand-600"
                                checked={!selected[t.table]!.includes(col.name)}
                                onChange={(e) => {
                                  const excl = selected[t.table]!.filter((x) => x !== col.name);
                                  if (!e.target.checked) excl.push(col.name);
                                  setSelected({ ...selected, [t.table]: excl });
                                }}
                              />
                              <span className="font-mono text-xs">{col.name}</span>
                              <span className="text-[11px] text-slate-400">{col.type}</span>
                            </label>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </CardBody>
          </>
        ) : step === 2 ? (
          <>
            <CardHeader title="Options" />
            <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="Batch interval (seconds)" hint="How often changes are applied. Lower means less lag, more destination load.">
                {(id) => <Input id={id} inputMode="numeric" value={options.batchIntervalSeconds} onChange={(e) => setOptions({ ...options, batchIntervalSeconds: Number(e.target.value) || 0 })} />}
              </Field>
              <Field label="Max events per batch">
                {(id) => <Input id={id} inputMode="numeric" value={options.maxEventsPerBatch} onChange={(e) => setOptions({ ...options, maxEventsPerBatch: Number(e.target.value) || 0 })} />}
              </Field>
              <Field label="Delete mode">
                {(id) => (
                  <Select id={id} value={options.deleteMode} onChange={(e) => setOptions({ ...options, deleteMode: e.target.value as Options["deleteMode"] })}>
                    <option value="hard">Hard delete</option>
                    <option value="soft">Soft delete (_lb_deleted = true)</option>
                  </Select>
                )}
              </Field>
              <Field label="Initial load">
                {(id) => (
                  <Select id={id} value={options.snapshotMode} onChange={(e) => setOptions({ ...options, snapshotMode: e.target.value as Options["snapshotMode"] })}>
                    <option value="initial">Snapshot existing rows, then stream changes</option>
                    <option value="no_data">Stream new changes only</option>
                  </Select>
                )}
              </Field>
              <Checkbox label="Change history" hint="Also append every change to <table>__changes." checked={options.changeHistory} onChange={(v) => setOptions({ ...options, changeHistory: v })} />
              <Checkbox label="Create missing tables" checked={options.createMissingTables} onChange={(v) => setOptions({ ...options, createMissingTables: v })} />
            </CardBody>
          </>
        ) : (
          <>
            <CardHeader title="Review" />
            <CardBody className="space-y-4 text-sm">
              <dl className="grid grid-cols-[10rem_1fr] gap-y-1.5">
                <dt className="text-slate-500">Name</dt><dd>{name}</dd>
                <dt className="text-slate-500">Source</dt><dd>{conns.data?.find((c) => c.id === src)?.name}</dd>
                <dt className="text-slate-500">Destination</dt><dd>{conns.data?.find((c) => c.id === dst)?.name}</dd>
                <dt className="text-slate-500">Tables</dt>
                <dd className="font-mono text-xs">{input.tables.map((t) => t.table + ("excludeColumns" in t ? ` (minus ${t.excludeColumns!.join(", ")})` : "")).join(", ")}</dd>
                <dt className="text-slate-500">Batching</dt><dd>every {options.batchIntervalSeconds} s or {formatNumber(options.maxEventsPerBatch)} events</dd>
                <dt className="text-slate-500">Deletes</dt><dd>{options.deleteMode}{options.changeHistory ? ", with change history" : ""}</dd>
              </dl>
              {!parsed.success ? <ErrorNotice error={new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "))} /> : null}
              <Checkbox label="Start the pipeline now" checked={startNow} onChange={setStartNow} />
              <ErrorNotice error={create.error} />
            </CardBody>
          </>
        )}
        <div className="flex justify-between border-t border-slate-100 px-5 py-3">
          <Button variant="ghost" onClick={() => (step === 0 ? void navigate({ to: "/pipelines" }) : setStep(step - 1))}>{step === 0 ? "Cancel" : "Back"}</Button>
          {step < STEPS.length - 1 ? (
            <Button onClick={() => setStep(step + 1)} disabled={!canNext}>Next</Button>
          ) : (
            <Button onClick={() => create.mutate()} disabled={!canNext || create.isPending}>{startNow ? "Create and start" : "Create draft"}</Button>
          )}
        </div>
      </Card>
    </>
  );
}
