import { z } from "zod";
import { AgentId, Channel, IsoDateTime, PipelineId, QualifiedTableName, TokenScope } from "./common.ts";
import { TableSelection } from "./pipelines.ts";

export const DevLoginInput = z.object({
  email: z.email(),
  name: z.string().min(1).max(100).optional(),
});

export const Session = z.object({
  token: z.string(),
  user: z.object({ userId: z.string(), email: z.string(), name: z.string().optional() }),
  org: z.object({ orgId: z.string(), name: z.string(), plan: z.string() }),
});
export type Session = z.infer<typeof Session>;

export const TokenCreateInput = z.object({
  name: z.string().min(1).max(100),
  scope: TokenScope.default("read"),
});

export const ApiTokenInfo = z.object({
  tokenId: z.string(),
  name: z.string(),
  scope: TokenScope,
  prefix: z.string(),
  createdAt: IsoDateTime,
  lastUsedAt: IsoDateTime.optional(),
});
export type ApiTokenInfo = z.infer<typeof ApiTokenInfo>;

/** Returned once at creation: the secret is never retrievable again. */
export const ApiTokenCreated = ApiTokenInfo.extend({ token: z.string() });

export const AgentCreateInput = z.object({ name: z.string().min(1).max(100) });

export const AgentCreated = z.object({
  agentId: AgentId,
  name: z.string(),
  token: z.string(),
  dockerRun: z.string(),
});

export const AddTablesInput = z.object({ tables: z.array(TableSelection).min(1).max(1000) });

export const ResyncTableInput = z.object({ table: QualifiedTableName });

export const RunValidationInput = z.object({ tables: z.array(QualifiedTableName).optional() });

export const ValidationTableResult = z.object({
  table: QualifiedTableName,
  sourceRows: z.number().int().nullable(),
  destinationRows: z.number().int().nullable(),
  match: z.boolean(),
  message: z.string().optional(),
});

export const ValidationReport = z.object({
  validationId: z.string(),
  pipelineId: PipelineId,
  at: IsoDateTime,
  status: z.enum(["pending", "done", "failed"]),
  tables: z.array(ValidationTableResult).optional(),
  message: z.string().optional(),
  completedAt: IsoDateTime.optional(),
});
export type ValidationReport = z.infer<typeof ValidationReport>;

export const CommandStatus = z.object({
  commandId: z.string(),
  type: z.string(),
  status: z.enum(["pending", "sent", "done", "failed"]),
  at: IsoDateTime,
  completedAt: IsoDateTime.optional(),
  result: z.unknown().optional(),
});

export const AuditEntry = z.object({
  auditId: z.string(),
  at: IsoDateTime,
  actorType: z.enum(["user", "token", "agent", "system"]),
  actorId: z.string(),
  actorName: z.string().optional(),
  channel: Channel,
  action: z.string(),
  target: z.string().optional(),
  outcome: z.enum(["ok", "denied", "error", "pending_confirmation"]),
  message: z.string().optional(),
});
export type AuditEntry = z.infer<typeof AuditEntry>;

/** Source table listing (from the agent): names and estimates only, never data. */
export const SourceTable = z.object({
  table: QualifiedTableName,
  rowEstimate: z.number().int().nullable(),
  hasPrimaryKey: z.boolean(),
  columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
});
export type SourceTable = z.infer<typeof SourceTable>;

export const PrerequisiteCheck = z.object({
  name: z.string(),
  ok: z.boolean(),
  detail: z.string(),
  fixSql: z.string().optional(),
});
export type PrerequisiteCheck = z.infer<typeof PrerequisiteCheck>;
