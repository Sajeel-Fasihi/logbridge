import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { CodeBlock, EmptyState, ErrorNotice, Notice, PageHeader } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/utils";

export function SettingsPage() {
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: ["tokens"], queryFn: api.tokens });
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "write">("read");
  const [created, setCreated] = useState<{ name: string; token: string; scope: string } | null>(null);
  const create = useMutation({
    mutationFn: () => api.createToken(name, scope),
    onSuccess: (t) => {
      setCreated({ name: t.name, token: t.token, scope: t.scope });
      setName("");
      setScope("read");
      void qc.invalidateQueries({ queryKey: ["tokens"] });
    },
  });
  const revoke = useMutation({ mutationFn: (id: string) => api.revokeToken(id), onSuccess: () => qc.invalidateQueries({ queryKey: ["tokens"] }) });
  const mcpUrl = `${window.location.protocol}//${window.location.hostname}:8787/mcp`;
  const token = created?.token ?? "<your API token>";

  return (
    <>
      <PageHeader title="API tokens & MCP" description="Tokens authenticate the REST API and the MCP server. Read-only by default." />
      <div className="space-y-6">
        <Card>
          <CardHeader title="Create a token" />
          <CardBody>
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
              <Field label="Name" className="min-w-60 flex-1">
                {(id) => <Input id={id} required value={name} onChange={(e) => setName(e.target.value)} placeholder="claude-code" />}
              </Field>
              <Field label="Scope" className="w-56">
                {(id) => (
                  <Select id={id} value={scope} onChange={(e) => setScope(e.target.value as "read" | "write")}>
                    <option value="read">Read-only</option>
                    <option value="write">Write (start, pause, resync…)</option>
                  </Select>
                )}
              </Field>
              <Button type="submit" disabled={create.isPending}>Create token</Button>
            </form>
            {scope === "write" ? <div className="mt-3"><Notice tone="warn">Write tokens let assistants create, start, pause and resync pipelines. Destructive tools still need a second, confirming call.</Notice></div> : null}
            <div className="mt-3"><ErrorNotice error={create.error} /></div>
            {created ? (
              <div className="mt-4 space-y-2">
                <Notice tone="ok">Token "{created.name}" ({created.scope}) created. Copy it now; it is not shown again.</Notice>
                <CodeBlock code={created.token} />
              </div>
            ) : null}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Tokens" />
          {!tokens.data?.length ? (
            <EmptyState title="No tokens" />
          ) : (
            <Table>
              <THead><tr><TH>Name</TH><TH>Scope</TH><TH>Prefix</TH><TH>Created</TH><TH>Last used</TH><TH /></tr></THead>
              <TBody>
                {tokens.data.map((t) => (
                  <TR key={t.tokenId}>
                    <TD className="font-medium">{t.name}</TD>
                    <TD><Badge tone={t.scope === "write" ? "amber" : "gray"}>{t.scope}</Badge></TD>
                    <TD className="font-mono text-xs text-slate-500">{t.prefix}…</TD>
                    <TD className="text-xs text-slate-500">{timeAgo(t.createdAt)}</TD>
                    <TD className="text-xs text-slate-500">{timeAgo(t.lastUsedAt)}</TD>
                    <TD className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => { if (confirm(`Revoke token "${t.name}"? Anything using it stops working.`)) revoke.mutate(t.tokenId); }}>Revoke</Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
          <ErrorNotice error={revoke.error ?? tokens.error} />
        </Card>

        <Card>
          <CardHeader title="Connect an AI assistant (MCP)" description="Streamable HTTP endpoint with bearer-token auth. 16 tools; no credentials or row data are ever returned." />
          <CardBody className="space-y-4 text-sm">
            <div>
              <p className="mb-1 font-medium">Claude Code</p>
              <CodeBlock code={`claude mcp add --transport http logbridge ${mcpUrl} \\\n  --header "Authorization: Bearer ${token}"`} />
            </div>
            <div>
              <p className="mb-1 font-medium">Cursor / other clients (mcp.json)</p>
              <CodeBlock code={JSON.stringify({ mcpServers: { logbridge: { url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)} />
            </div>
            <p className="text-slate-600">
              Claude Desktop custom connectors need a public HTTPS URL; while Logbridge runs locally, use a temporary tunnel for that test only.
              Every MCP call appears in the Activity log with channel <Badge tone="amber">mcp</Badge>.
            </p>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
