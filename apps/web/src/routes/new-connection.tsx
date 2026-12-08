import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { ErrorNotice, Notice, PageHeader } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { buildSettings, defaultValues, validateConnection, visibleFields } from "@/lib/connection-form";
import { CONNECTION_TYPES, type ConnType } from "@/lib/connection-types";

export function NewConnectionPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const agents = useQuery({ queryKey: ["agents"], queryFn: api.agents });
  const [type, setType] = useState<ConnType>("postgres_source");
  const [name, setName] = useState("");
  const [agentId, setAgentId] = useState("");
  const [values, setValues] = useState<Record<string, string>>(() => defaultValues("postgres_source"));
  const [errors, setErrors] = useState<Record<string, string>>({});

  const chosenAgent = agentId || agents.data?.[0]?.id || "";
  const create = useMutation({
    mutationFn: (input: unknown) => api.createConnection(input),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ["connections"] });
      void navigate({ to: "/connections/$connectionId", params: { connectionId: c.id } });
    },
  });

  function submit() {
    const input = { type, name, agentId: chosenAgent, settings: buildSettings(type, values) };
    const v = validateConnection(input);
    setErrors(v.errors);
    if (v.ok) create.mutate(input);
  }

  return (
    <>
      <PageHeader title="New connection" description="Connections are created here or via the REST API only. MCP cannot create connections, by design." />
      {agents.data && agents.data.length === 0 ? (
        <Notice tone="warn">
          Register an agent first: <Link to="/agents" className="font-medium underline">Agents</Link>.
        </Notice>
      ) : (
        <Card>
          <CardHeader title="Connection details" />
          <CardBody>
            <form
              className="grid grid-cols-1 gap-4 md:grid-cols-2"
              onSubmit={(e) => { e.preventDefault(); submit(); }}
              noValidate
            >
              <Field label="Type">
                {(id) => (
                  <Select id={id} value={type} onChange={(e) => { const t = e.target.value as ConnType; setType(t); setValues(defaultValues(t)); setErrors({}); }}>
                    {CONNECTION_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Agent" hint="The agent that reaches this database.">
                {(id) => (
                  <Select id={id} value={chosenAgent} onChange={(e) => setAgentId(e.target.value)}>
                    {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.status})</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Name" hint={errors.name}>
                {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="orders-db" aria-invalid={!!errors.name} />}
              </Field>
              <div className="hidden md:block" />
              {visibleFields(type, values).map((f) => (
                <Field key={`${type}.${f.key}`} label={f.label + (f.optional ? " (optional)" : "")} hint={errors[f.key] ? <span className="text-red-600">{errors[f.key]}</span> : f.hint}>
                  {(id) =>
                    f.kind === "select" ? (
                      <Select id={id} value={values[f.key] ?? ""} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}>
                        {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </Select>
                    ) : (
                      <Input
                        id={id}
                        inputMode={f.kind === "number" ? "numeric" : undefined}
                        className={f.kind === "env" ? "font-mono" : undefined}
                        value={values[f.key] ?? ""}
                        placeholder={f.placeholder}
                        aria-invalid={!!errors[f.key]}
                        onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                      />
                    )
                  }
                </Field>
              ))}
              <div className="md:col-span-2 space-y-3">
                {errors.form ? <ErrorNotice error={new Error(errors.form)} /> : null}
                <ErrorNotice error={create.error} />
                <div className="flex gap-2">
                  <Button type="submit" disabled={create.isPending || !chosenAgent}>Create connection</Button>
                  <Link to="/connections"><Button variant="ghost">Cancel</Button></Link>
                </div>
              </div>
            </form>
          </CardBody>
        </Card>
      )}
    </>
  );
}
