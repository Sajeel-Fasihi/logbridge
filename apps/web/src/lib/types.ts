import type { ApiTokenInfo, AuditEntry, Connection, MetricPoint, Pipeline, PrerequisiteCheck, SourceTable, TableState, ValidationReport, ApplyError } from "@logbridge/contracts";

export type { ApiTokenInfo, AuditEntry, Connection, MetricPoint, Pipeline, PrerequisiteCheck, SourceTable, TableState, ValidationReport, ApplyError };

export interface Agent {
  id: string;
  name: string;
  version?: string;
  status: "pending" | "online" | "offline";
  lastHeartbeatAt?: string;
  createdAt: string;
}

export interface AgentCreated {
  agentId: string;
  name: string;
  token: string;
  dockerRun: string;
}

export interface Me {
  principal: { kind: string; actorId: string; actorName?: string; scope: string };
  org: { orgId: string; name: string; plan?: string };
}

export interface CommandStatus {
  commandId: string;
  type: string;
  status: "pending" | "sent" | "done" | "failed";
  at: string;
  completedAt?: string;
  result?: { ok?: boolean; message?: string; data?: unknown } | unknown;
}

export interface PipelineStatusView {
  pipeline: Pipeline;
  agent: Agent | null;
  lagSeconds: number | null;
  rowsPerMinute: number | null;
  metricsAt: string | null;
  tables: Omit<TableState, "pipelineId">[];
  recentErrors: Omit<ApplyError, "pipelineId">[];
}

export interface SourceTablesView {
  tables: SourceTable[];
  listedAt?: string;
  refreshCommandId?: string;
}

export interface PrerequisitesView {
  sql: string;
  lastCheck: { ok: boolean; at: string; checks: PrerequisiteCheck[]; message?: string } | null;
  recheckCommandId?: string;
}
