import { StatusBadge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/misc";
import { commandMessage } from "@/lib/api";
import type { CommandStatus } from "@/lib/types";

export function CommandResult({ command }: { command: CommandStatus | undefined }) {
  if (!command) return null;
  const busy = command.status === "pending" || command.status === "sent";
  const ok = (command.result as { ok?: boolean } | undefined)?.ok;
  return (
    <div className="flex items-start gap-2 text-sm" role="status">
      {busy ? <Spinner className="mt-0.5 text-brand-600" /> : <StatusBadge status={command.status === "done" && ok !== false ? "ok" : "failed"} />}
      <span className="text-slate-700">{commandMessage(command)}</span>
    </div>
  );
}
