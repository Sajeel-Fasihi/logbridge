import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { CodeBlock, EmptyState, ErrorNotice, Notice, PageHeader, Spinner } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";
import type { AgentCreated } from "@/lib/types";
import { timeAgo } from "@/lib/utils";

export function AgentsPage() {
  const qc = useQueryClient();
  const agents = useQuery({ queryKey: ["agents"], queryFn: api.agents, refetchInterval: 10_000 });
  const [name, setName] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [created, setCreated] = useState<AgentCreated | null>(null);
  const create = useMutation({
    mutationFn: () => api.createAgent(name),
    onSuccess: (a) => {
      setCreated(a);
      setShowForm(false);
      setName("");
      void qc.invalidateQueries({ queryKey: ["agents"] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteAgent(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["agents"] }),
  });

  return (
    <>
      <PageHeader
        title="Agents"
        description="The agent runs inside your network, reads database logs and writes to your destination. It only makes outbound calls to Logbridge."
        actions={
          <Button onClick={() => { setShowForm(true); setCreated(null); }}>
            <Plus className="size-4" /> New agent
          </Button>
        }
      />

      {showForm ? (
        <Card className="mb-6">
          <CardHeader title="Register an agent" />
          <CardBody>
            <form className="flex items-end gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
              <Field label="Name" className="flex-1">
                {(id) => <Input id={id} required value={name} onChange={(e) => setName(e.target.value)} placeholder="prod-vpc-agent" />}
              </Field>
              <Button type="submit" disabled={create.isPending}>Create</Button>
              <Button variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
            </form>
            <div className="mt-3"><ErrorNotice error={create.error} /></div>
          </CardBody>
        </Card>
      ) : null}

      {created ? (
        <Card className="mb-6 border-emerald-200">
          <CardHeader title={`Agent "${created.name}" created`} description="Run this on a host that can reach your databases. The token is shown once." actions={<Button variant="ghost" size="sm" onClick={() => setCreated(null)}>Done</Button>} />
          <CardBody className="space-y-3">
            <CodeBlock code={created.dockerRun} />
            <Notice tone="warn">
              Put database passwords in <code className="font-mono">logbridge-secrets.env</code> on the agent host (for example <code className="font-mono">PG_SOURCE_PASSWORD=…</code>).
              Connections in Logbridge store only the variable names, never the values.
            </Notice>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        {agents.isLoading ? (
          <div className="p-6"><Spinner /></div>
        ) : agents.error ? (
          <div className="p-4"><ErrorNotice error={agents.error} /></div>
        ) : !agents.data?.length ? (
          <EmptyState title="No agents yet">Register an agent to start replicating.</EmptyState>
        ) : (
          <Table>
            <THead>
              <tr><TH>Name</TH><TH>Status</TH><TH>Version</TH><TH>Last heartbeat</TH><TH>ID</TH><TH /></tr>
            </THead>
            <TBody>
              {agents.data.map((a) => (
                <TR key={a.id}>
                  <TD className="font-medium">{a.name}</TD>
                  <TD><StatusBadge status={a.status} /></TD>
                  <TD className="text-slate-500">{a.version ?? "–"}</TD>
                  <TD className="text-slate-500">{timeAgo(a.lastHeartbeatAt)}</TD>
                  <TD className="font-mono text-xs text-slate-500">{a.id}</TD>
                  <TD className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete ${a.name}`}
                      onClick={() => { if (confirm(`Delete agent "${a.name}"? Its token stops working immediately.`)) remove.mutate(a.id); }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        {remove.error ? <div className="p-4"><ErrorNotice error={remove.error} /></div> : null}
      </Card>
    </>
  );
}
