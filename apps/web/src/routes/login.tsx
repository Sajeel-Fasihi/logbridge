import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { ErrorNotice } from "@/components/ui/misc";
import { api, session } from "@/lib/api";

/** Local dev sign-in (stand-in for Cognito). Issues a signed session JWT for the given email. */
export function LoginPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const login = useMutation({
    mutationFn: () => api.devLogin(email),
    onSuccess: (r) => {
      session.set(r.token);
      void navigate({ to: "/pipelines" });
    },
  });
  return (
    <div className="grid min-h-full place-items-center p-6">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2">
          <div className="grid size-9 place-items-center rounded-md bg-brand-600 text-sm font-bold text-white">LB</div>
          <div>
            <p className="font-semibold">Logbridge</p>
            <p className="text-xs text-slate-500">Log-based replication with a built-in MCP server</p>
          </div>
        </div>
        <Card>
          <CardBody>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                login.mutate();
              }}
            >
              <Field label="Work email" hint="Local development sign-in. Your org is created on first sign-in.">
                {(id) => <Input id={id} type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />}
              </Field>
              <ErrorNotice error={login.error} />
              <Button type="submit" className="w-full" disabled={login.isPending}>
                {login.isPending ? "Signing in…" : "Sign in"}
              </Button>
            </form>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
