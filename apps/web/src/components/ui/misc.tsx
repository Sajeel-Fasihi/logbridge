import { Check, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ApiRequestError } from "@/lib/api";
import { cn } from "@/lib/utils";

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="mt-1 text-sm text-slate-500">{description}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-12 text-center">
      <p className="text-sm font-medium text-slate-800">{title}</p>
      {children ? <div className="mt-2 text-sm text-slate-500">{children}</div> : null}
    </div>
  );
}

export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiRequestError ? error.message : error instanceof Error ? error.message : String(error);
  const details = error instanceof ApiRequestError && Array.isArray(error.details) ? (error.details as { path?: unknown; message?: string }[]) : [];
  return (
    <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      {msg}
      {details.length ? (
        <ul className="mt-1 list-disc pl-5 text-xs">
          {details.slice(0, 6).map((d, i) => (
            <li key={i}>{[Array.isArray(d.path) ? d.path.join(".") : d.path, d.message].filter(Boolean).join(": ")}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "ok"; children: ReactNode }) {
  const cls = { info: "border-brand-100 bg-brand-50 text-brand-700", warn: "border-amber-200 bg-amber-50 text-amber-900", ok: "border-emerald-200 bg-emerald-50 text-emerald-800" }[tone];
  return <div className={cn("rounded-md border px-3 py-2 text-sm", cls)}>{children}</div>;
}

export function CodeBlock({ code, className }: { code: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={cn("relative", className)}>
      <pre className="overflow-x-auto rounded-md bg-slate-900 p-3 pr-12 font-mono text-xs leading-relaxed text-slate-100">{code}</pre>
      <button
        type="button"
        aria-label="Copy"
        className="absolute right-2 top-2 rounded p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
        onClick={() => {
          void navigator.clipboard?.writeText(code);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cn("inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent", className)} aria-label="Loading" />;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-semibold">{value}</p>
      {hint ? <p className="text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}
