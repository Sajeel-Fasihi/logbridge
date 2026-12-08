import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ErrorList } from "@/components/error-list";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState, ErrorNotice, PageHeader, Spinner } from "@/components/ui/misc";
import { api } from "@/lib/api";

export function ErrorsPage() {
  const pipes = useQuery({ queryKey: ["pipelines"], queryFn: api.pipelines });
  const errors = useQueries({
    queries: (pipes.data ?? []).map((p) => ({ queryKey: ["pipeline-errors", p.id], queryFn: () => api.pipelineErrors(p.id, 50), refetchInterval: 15_000 })),
  });
  if (pipes.isLoading) return <Spinner />;
  const withErrors = (pipes.data ?? []).map((p, i) => ({ p, q: errors[i]! })).filter(({ q }) => (q.data?.length ?? 0) > 0 || q.error);
  return (
    <>
      <PageHeader title="Errors" description="Apply errors from the last 30 days, per pipeline. Values are masked by the agent." />
      <ErrorNotice error={pipes.error} />
      {!withErrors.length ? (
        <Card><EmptyState title="No errors">{errors.some((q) => q.isLoading) ? "Loading…" : "All pipelines are applying cleanly."}</EmptyState></Card>
      ) : (
        <div className="space-y-6">
          {withErrors.map(({ p, q }) => (
            <Card key={p.id}>
              <CardHeader title={<Link to="/pipelines/$pipelineId" params={{ pipelineId: p.id }} className="text-brand-700 hover:underline">{p.name}</Link>} description={`${q.data?.length ?? 0} error(s)`} />
              {q.error ? <ErrorNotice error={q.error} /> : <ErrorList errors={q.data ?? []} />}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
