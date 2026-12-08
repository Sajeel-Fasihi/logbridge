import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import { Activity, AlertTriangle, Cable, KeyRound, LogOut, Server, Workflow } from "lucide-react";
import type { ReactNode } from "react";
import { api, session } from "@/lib/api";

const nav: { to: string; label: string; icon: ReactNode }[] = [
  { to: "/pipelines", label: "Pipelines", icon: <Workflow className="size-4" /> },
  { to: "/connections", label: "Connections", icon: <Cable className="size-4" /> },
  { to: "/agents", label: "Agents", icon: <Server className="size-4" /> },
  { to: "/errors", label: "Errors", icon: <AlertTriangle className="size-4" /> },
  { to: "/activity", label: "Activity log", icon: <Activity className="size-4" /> },
  { to: "/settings", label: "API tokens & MCP", icon: <KeyRound className="size-4" /> },
];

export function AppLayout() {
  const navigate = useNavigate();
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, staleTime: 60_000 });
  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex h-14 items-center gap-2 border-b border-slate-100 px-5">
          <div className="grid size-7 place-items-center rounded-md bg-brand-600 text-xs font-bold text-white">LB</div>
          <div>
            <p className="text-sm font-semibold leading-tight">Logbridge</p>
            <p className="text-[11px] leading-tight text-slate-500">Data Integration</p>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 p-3">
          {nav.map((n) => (
            <Link
              key={n.to}
              to={n.to}
              className="flex items-center gap-2.5 rounded-md px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              activeProps={{ className: "bg-brand-50 !text-brand-700 font-medium" }}
            >
              {n.icon}
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="border-t border-slate-100 p-3">
          <p className="truncate px-2 text-xs text-slate-500" title={me.data?.principal.actorName}>
            {me.data?.principal.actorName ?? "…"}
          </p>
          <p className="truncate px-2 text-[11px] text-slate-400">{me.data ? `${me.data.org.name} · ${me.data.org.plan ?? "free"}` : ""}</p>
          <button
            type="button"
            className="mt-2 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100"
            onClick={() => {
              session.clear();
              void navigate({ to: "/login" });
            }}
          >
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-8 py-8">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
