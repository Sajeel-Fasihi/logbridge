import { z } from "zod";
import { ConnectionId, IsoDateTime, PipelineId, QualifiedTableName, Identifier } from "./common.ts";

export const TableSelection = z.object({
  table: QualifiedTableName,
  /** If set, only these columns replicate (primary key columns are always included). */
  includeColumns: z.array(Identifier).optional(),
  excludeColumns: z.array(Identifier).optional(),
  /** Destination table name override; defaults to the source table name. */
  targetName: Identifier.optional(),
});
export type TableSelection = z.infer<typeof TableSelection>;

export const PipelineOptions = z.object({
  batchIntervalSeconds: z.number().int().min(1).max(3600).default(30),
  maxEventsPerBatch: z.number().int().min(1).max(1_000_000).default(50_000),
  deleteMode: z.enum(["hard", "soft"]).default("hard"),
  changeHistory: z.boolean().default(false),
  createMissingTables: z.boolean().default(true),
  snapshotMode: z.enum(["initial", "no_data"]).default("initial"),
});
export type PipelineOptions = z.infer<typeof PipelineOptions>;

/** Desired state is what the user/agent asked for; the agent reports observed status separately. */
export const PipelineDesiredState = z.enum(["draft", "running", "paused"]);
export type PipelineDesiredState = z.infer<typeof PipelineDesiredState>;

export const PipelineStatus = z.enum(["draft", "starting", "snapshotting", "streaming", "paused", "error", "stopped"]);
export type PipelineStatus = z.infer<typeof PipelineStatus>;

export const PipelineInput = z.object({
  name: z.string().min(1).max(100),
  sourceConnectionId: ConnectionId,
  destinationConnectionId: ConnectionId,
  tables: z.array(TableSelection).min(1).max(5000),
  options: PipelineOptions.prefault({}),
});
export type PipelineInput = z.infer<typeof PipelineInput>;

export const Pipeline = PipelineInput.extend({
  id: PipelineId,
  /** The agent that runs this pipeline (the source connection's agent). */
  agentId: z.string(),
  desiredState: PipelineDesiredState,
  status: PipelineStatus,
  statusMessage: z.string().optional(),
  /** Incremented on every config change so the agent can detect updates cheaply. */
  configVersion: z.number().int().min(1),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Pipeline = z.infer<typeof Pipeline>;

export const TablePhase = z.enum(["pending", "snapshotting", "streaming", "paused_ddl", "resyncing", "error"]);
export type TablePhase = z.infer<typeof TablePhase>;

export const TableState = z.object({
  pipelineId: PipelineId,
  table: QualifiedTableName,
  phase: TablePhase,
  snapshotRowsDone: z.number().int().min(0).default(0),
  snapshotRowsEstimate: z.number().int().min(0).optional(),
  lastSrcPos: z.string().optional(),
  lastAppliedAt: IsoDateTime.optional(),
  message: z.string().max(2000).optional(),
});
export type TableState = z.infer<typeof TableState>;

export const MetricPoint = z.object({
  pipelineId: PipelineId,
  at: IsoDateTime,
  lagSeconds: z.number().min(0),
  rowsPerMinute: z.number().min(0),
  eventsApplied: z.number().int().min(0),
});
export type MetricPoint = z.infer<typeof MetricPoint>;

/** Apply errors carry masked values only: never row data (MCP safety rule #2). */
export const ApplyError = z.object({
  pipelineId: PipelineId,
  id: z.string(),
  at: IsoDateTime,
  table: QualifiedTableName.optional(),
  kind: z.enum(["connection", "ddl", "type_mismatch", "constraint", "permission", "unknown"]),
  message: z.string().max(4000),
});
export type ApplyError = z.infer<typeof ApplyError>;
