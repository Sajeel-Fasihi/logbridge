import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorNotice, PageHeader, Spinner } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/utils";

export function PipelinesPage() {
  const pipes = useQuery({ queryKey: ["pipelines"], queryFn: api.pipelines, refetchInterval: 10_000 });
  const conns = useQuery({ queryKey: ["connections"], queryFn: api.connections });
  const connName = (id: string) => conns.data?.find((c) => c.id === id)?.name ?? id;
  return (
    <>
      <PageHeader
        title="Pipelines"
        description="Each pipeline replicates selected tables from one source to one destination."
        actions={<Link to="/pipelines/new"><Button><Plus className="size-4" /> New pipeline</Button></Link>}
      />
      <Card>
        {pipes.isLoading ? (
          <div className="p-6"><Spinner /></div>
        ) : pipes.error ? (
          <div className="p-4"><ErrorNotice error={pipes.error} /></div>
        ) : !pipes.data?.length ? (
          <EmptyState title="No pipelines yet">
            <Link to="/pipelines/new" className="text-brand-700 hover:underline">Create your first pipeline</Link>
          </EmptyState>
        ) : (
          <Table>
            <THead>
              <tr><TH>Name</TH><TH>Status</TH><TH>Desired</TH><TH>Source → destination</TH><TH>Tables</TH><TH>Updated</TH></tr>
            </THead>
            <TBody>
              {pipes.data.map((p) => (
                <TR key={p.id}>
                  <TD>
                    <Link to="/pipelines/$pipelineId" params={{ pipelineId: p.id }} className="font-medium text-brand-700 hover:underline">{p.name}</Link>
                    {p.statusMessage ? <p className="max-w-xs truncate text-xs text-slate-500" title={p.statusMessage}>{p.statusMessage}</p> : null}
                  </TD>
                  <TD><StatusBadge status={p.status} /></TD>
                  <TD className="text-xs text-slate-500">{p.desiredState}</TD>
                  <TD className="text-slate-600">{connName(p.sourceConnectionId)} → {connName(p.destinationConnectionId)}</TD>
                  <TD>{p.tables.length}</TD>
                  <TD className="text-xs text-slate-500">{timeAgo(p.updatedAt)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
