import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

/** Polls an agent command until it completes (agents pick commands up on their 15 s sync). */
export function useCommand(commandId: string | undefined, onDone?: () => void) {
  return useQuery({
    queryKey: ["command", commandId],
    enabled: !!commandId,
    queryFn: async () => {
      const c = await api.command(commandId!);
      if ((c.status === "done" || c.status === "failed") && onDone) onDone();
      return c;
    },
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === "done" || s === "failed" ? false : 2000;
    },
  });
}
