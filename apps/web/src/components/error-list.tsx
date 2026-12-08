import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/misc";
import type { ApplyError } from "@/lib/types";
import { timeAgo } from "@/lib/utils";

export function ErrorList({ errors }: { errors: Omit<ApplyError, "pipelineId">[] }) {
  if (!errors.length) return <EmptyState title="No errors" />;
  return (
    <ul className="divide-y divide-slate-100">
      {errors.map((e) => (
        <li key={e.id} className="px-5 py-3 text-sm">
          <div className="flex items-center gap-2">
            <Badge tone="red">{e.kind.replace(/_/g, " ")}</Badge>
            {e.table ? <span className="font-mono text-xs text-slate-600">{e.table}</span> : null}
            <span className="ml-auto text-xs text-slate-500" title={e.at}>{timeAgo(e.at)}</span>
          </div>
          <p className="mt-1 break-words font-mono text-xs text-slate-700">{e.message}</p>
        </li>
      ))}
    </ul>
  );
}
