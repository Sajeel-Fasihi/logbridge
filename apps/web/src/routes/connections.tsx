import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorNotice, PageHeader, Spinner } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";
import { connectionTarget, isSource, typeLabel } from "@/lib/connection-types";
import { timeAgo } from "@/lib/utils";

export function ConnectionsPage() {
  const conns = useQuery({ queryKey: ["connections"], queryFn: api.connections });
  const agents = useQuery({ queryKey: ["agents"], queryFn: api.agents });
  const agentName = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? id;
  return (
    <>
      <PageHeader
        title="Connections"
        description="Sources and destinations. Settings are stored here; secrets stay in the agent's environment."
        actions={
          <Link to="/connections/new">
            <Button><Plus className="size-4" /> New connection</Button>
          </Link>
        }
      />
      <Card>
        {conns.isLoading ? (
          <div className="p-6"><Spinner /></div>
        ) : conns.error ? (
          <div className="p-4"><ErrorNotice error={conns.error} /></div>
        ) : !conns.data?.length ? (
          <EmptyState title="No connections yet">Create a source and a destination, then build a pipeline.</EmptyState>
        ) : (
          <Table>
            <THead>
              <tr><TH>Name</TH><TH>Type</TH><TH>Target</TH><TH>Agent</TH><TH>Last test</TH></tr>
            </THead>
            <TBody>
              {conns.data.map((c) => (
                <TR key={c.id}>
                  <TD>
                    <Link to="/connections/$connectionId" params={{ connectionId: c.id }} className="font-medium text-brand-700 hover:underline">
                      {c.name}
                    </Link>
                  </TD>
                  <TD>
                    <Badge tone={isSource(c.type) ? "blue" : "gray"}>{typeLabel(c.type)}</Badge>
                  </TD>
                  <TD className="font-mono text-xs text-slate-600">{connectionTarget(c)}</TD>
                  <TD className="text-slate-600">{agentName(c.agentId)}</TD>
                  <TD>
                    {c.lastTest ? (
                      <span className="flex items-center gap-2">
                        <StatusBadge status={c.lastTest.ok ? "ok" : "failed"} />
                        <span className="text-xs text-slate-500">{timeAgo(c.lastTest.at)}</span>
                      </span>
                    ) : (
                      <span className="text-xs text-slate-400">not tested</span>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
