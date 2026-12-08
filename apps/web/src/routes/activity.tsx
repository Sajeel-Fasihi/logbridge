import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { EmptyState, ErrorNotice, PageHeader, Spinner } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";

const channelTone = { ui: "blue", api: "gray", mcp: "amber", agent: "green", system: "gray" } as const;

export function ActivityPage() {
  const [channel, setChannel] = useState("all");
  const audit = useInfiniteQuery({
    queryKey: ["audit"],
    queryFn: ({ pageParam }) => api.audit(100, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.cursor ?? undefined,
    refetchInterval: 15_000,
  });
  const entries = (audit.data?.pages.flatMap((p) => p.entries) ?? []).filter((e) => channel === "all" || e.channel === channel);
  return (
    <>
      <PageHeader
        title="Activity log"
        description="Every action from the UI, REST API, MCP and agents. Kept for 365 days."
        actions={
          <Select aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)} className="w-40">
            <option value="all">All channels</option>
            <option value="ui">UI</option>
            <option value="api">API</option>
            <option value="mcp">MCP</option>
            <option value="agent">Agent</option>
          </Select>
        }
      />
      <Card>
        {audit.isLoading ? (
          <div className="p-6"><Spinner /></div>
        ) : audit.error ? (
          <div className="p-4"><ErrorNotice error={audit.error} /></div>
        ) : !entries.length ? (
          <EmptyState title="No activity" />
        ) : (
          <Table>
            <THead><tr><TH>Time</TH><TH>Channel</TH><TH>Actor</TH><TH>Action</TH><TH>Target</TH><TH>Outcome</TH></tr></THead>
            <TBody>
              {entries.map((e) => (
                <TR key={e.auditId}>
                  <TD className="whitespace-nowrap text-xs text-slate-500" title={e.at}>{new Date(e.at).toLocaleString()}</TD>
                  <TD><Badge tone={channelTone[e.channel]}>{e.channel}</Badge></TD>
                  <TD className="text-xs">{e.actorName ?? e.actorId}<span className="ml-1 text-slate-400">({e.actorType})</span></TD>
                  <TD className="font-mono text-xs">{e.action}</TD>
                  <TD className="font-mono text-xs text-slate-500">{e.target ?? ""}</TD>
                  <TD>
                    <StatusBadge status={e.outcome} />
                    {e.message ? <p className="max-w-xs truncate text-xs text-slate-500" title={e.message}>{e.message}</p> : null}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        {audit.hasNextPage ? (
          <div className="border-t border-slate-100 p-3 text-center">
            <Button variant="secondary" size="sm" onClick={() => void audit.fetchNextPage()} disabled={audit.isFetchingNextPage}>Load more</Button>
          </div>
        ) : null}
      </Card>
    </>
  );
}
