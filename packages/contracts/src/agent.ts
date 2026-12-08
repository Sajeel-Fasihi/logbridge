import { z } from "zod";
import { AgentId, IsoDateTime, PipelineId, QualifiedTableName } from "./common.ts";
import { ApplyError, MetricPoint, Pipeline, TableState } from "./pipelines.ts";
import { Connection } from "./connections.ts";

export const AgentStatus = z.enum(["pending", "online", "offline"]);

export const Agent = z.object({
  id: AgentId,
  name: z.string().min(1).max(100),
  version: z.string().optional(),
  status: AgentStatus,
  lastHeartbeatAt: IsoDateTime.optional(),
  createdAt: IsoDateTime,
});
export type Agent = z.infer<typeof Agent>;

export const AgentCommand = z.discriminatedUnion("type", [
  z.object({ id: z.string(), type: z.literal("pause"), pipelineId: PipelineId }),
  z.object({ id: z.string(), type: z.literal("resume"), pipelineId: PipelineId }),
  z.object({ id: z.string(), type: z.literal("resync_table"), pipelineId: PipelineId, table: QualifiedTableName }),
  z.object({ id: z.string(), type: z.literal("run_validation"), pipelineId: PipelineId, tables: z.array(QualifiedTableName).optional() }),
  z.object({ id: z.string(), type: z.literal("test_connection"), connectionId: z.string() }),
  z.object({ id: z.string(), type: z.literal("list_tables"), connectionId: z.string() }),
  z.object({ id: z.string(), type: z.literal("check_prerequisites"), connectionId: z.string() }),
]);
export type AgentCommandType = AgentCommand["type"];
export type AgentCommand = z.infer<typeof AgentCommand>;

export const CommandResult = z.object({
  commandId: z.string(),
  ok: z.boolean(),
  message: z.string().max(4000).optional(),
  /** Command-specific metadata (e.g. row counts for validation). Never row values. */
  data: z.record(z.string(), z.unknown()).optional(),
});
export type CommandResult = z.infer<typeof CommandResult>;

/** POST /v1/agent/sync — agent -> control plane. No row data, no secrets. */
export const AgentSyncRequest = z.object({
  agentVersion: z.string(),
  sentAt: IsoDateTime,
  pipelines: z
    .array(
      z.object({
        pipelineId: PipelineId,
        configVersion: z.number().int(),
        status: Pipeline.shape.status,
        tables: z.array(TableState.omit({ pipelineId: true })),
      }),
    )
    .default([]),
  metrics: z.array(MetricPoint).default([]),
  errors: z.array(ApplyError).default([]),
  commandResults: z.array(CommandResult).default([]),
});
export type AgentSyncRequest = z.infer<typeof AgentSyncRequest>;

/** Control plane -> agent. */
export const AgentSyncResponse = z.object({
  agentId: AgentId,
  serverTime: IsoDateTime,
  syncIntervalSeconds: z.number().int().min(1).default(15),
  pipelines: z.array(Pipeline),
  connections: z.array(Connection),
  commands: z.array(AgentCommand),
});
export type AgentSyncResponse = z.infer<typeof AgentSyncResponse>;
