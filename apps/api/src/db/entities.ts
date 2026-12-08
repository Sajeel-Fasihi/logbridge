import { Entity, type EntityConfiguration } from "electrodb";

/**
 * Single-table entities (CLAUDE.md section 9). Keys use explicit templates so the table stays readable in the
 * console (`ORG#org_x`, `PIPE#pipe_x`) and matches the documented design. `casing: "none"` keeps ids as-is.
 * Nested objects (connection settings, pipeline options, command payloads) are stored as maps (`any`) and
 * validated with the Zod contracts at the API boundary, not here.
 */
const service = "logbridge";

export function createEntities(config: EntityConfiguration) {
  const Org = new Entity(
    {
      model: { entity: "org", version: "1", service },
      attributes: {
        orgId: { type: "string", required: true },
        name: { type: "string", required: true },
        plan: { type: ["free", "team", "business", "managed"] as const, default: "free" },
        createdAt: { type: "string", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["orgId"], template: "ORG#${orgId}", casing: "none" }, sk: { field: "sk", composite: [], template: "META", casing: "none" } },
      },
    },
    config,
  );

  const User = new Entity(
    {
      model: { entity: "user", version: "1", service },
      attributes: {
        orgId: { type: "string", required: true },
        userId: { type: "string", required: true },
        email: { type: "string", required: true },
        name: { type: "string" },
        createdAt: { type: "string", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["orgId"], template: "ORG#${orgId}", casing: "none" }, sk: { field: "sk", composite: ["userId"], template: "USER#${userId}", casing: "none" } },
        byEmail: { index: "gsi1", pk: { field: "gsi1pk", composite: ["email"], template: "EMAIL#${email}", casing: "none" }, sk: { field: "gsi1sk", composite: [], template: "USER", casing: "none" } },
      },
    },
    config,
  );

  const ApiToken = new Entity(
    {
      model: { entity: "token", version: "1", service },
      attributes: {
        tokenHash: { type: "string", required: true },
        tokenId: { type: "string", required: true },
        orgId: { type: "string", required: true },
        name: { type: "string", required: true },
        scope: { type: ["read", "write"] as const, required: true },
        prefix: { type: "string", required: true },
        createdBy: { type: "string", required: true },
        createdAt: { type: "string", required: true },
        lastUsedAt: { type: "string" },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["tokenHash"], template: "TOKEN#${tokenHash}", casing: "none" }, sk: { field: "sk", composite: [], template: "META", casing: "none" } },
        byOrg: { index: "gsi1", pk: { field: "gsi1pk", composite: ["orgId"], template: "ORG#${orgId}", casing: "none" }, sk: { field: "gsi1sk", composite: ["tokenId"], template: "TOKEN#${tokenId}", casing: "none" } },
      },
    },
    config,
  );

  const Agent = new Entity(
    {
      model: { entity: "agent", version: "1", service },
      attributes: {
        orgId: { type: "string", required: true },
        agentId: { type: "string", required: true },
        name: { type: "string", required: true },
        tokenHash: { type: "string", required: true },
        version: { type: "string" },
        lastHeartbeatAt: { type: "string" },
        createdAt: { type: "string", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["orgId"], template: "ORG#${orgId}", casing: "none" }, sk: { field: "sk", composite: ["agentId"], template: "AGENT#${agentId}", casing: "none" } },
        byToken: { index: "gsi1", pk: { field: "gsi1pk", composite: ["tokenHash"], template: "AGENTTOKEN#${tokenHash}", casing: "none" }, sk: { field: "gsi1sk", composite: [], template: "AGENT", casing: "none" } },
      },
    },
    config,
  );

  const Connection = new Entity(
    {
      model: { entity: "connection", version: "1", service },
      attributes: {
        orgId: { type: "string", required: true },
        connectionId: { type: "string", required: true },
        agentId: { type: "string", required: true },
        name: { type: "string", required: true },
        type: { type: "string", required: true },
        settings: { type: "any", required: true },
        lastTest: { type: "any" },
        /** Cached result of the last list_tables command (names + row estimates only). */
        tables: { type: "any" },
        tablesAt: { type: "string" },
        prerequisites: { type: "any" },
        createdAt: { type: "string", required: true },
        updatedAt: { type: "string", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["orgId"], template: "ORG#${orgId}", casing: "none" }, sk: { field: "sk", composite: ["connectionId"], template: "CONN#${connectionId}", casing: "none" } },
      },
    },
    config,
  );

  const Pipeline = new Entity(
    {
      model: { entity: "pipeline", version: "1", service },
      attributes: {
        orgId: { type: "string", required: true },
        pipelineId: { type: "string", required: true },
        name: { type: "string", required: true },
        sourceConnectionId: { type: "string", required: true },
        destinationConnectionId: { type: "string", required: true },
        agentId: { type: "string", required: true },
        tables: { type: "any", required: true },
        options: { type: "any", required: true },
        desiredState: { type: ["draft", "running", "paused"] as const, required: true },
        status: { type: "string", required: true },
        configVersion: { type: "number", required: true },
        statusMessage: { type: "string" },
        createdAt: { type: "string", required: true },
        updatedAt: { type: "string", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["orgId"], template: "ORG#${orgId}", casing: "none" }, sk: { field: "sk", composite: ["pipelineId"], template: "PIPE#${pipelineId}", casing: "none" } },
      },
    },
    config,
  );

  const TableState = new Entity(
    {
      model: { entity: "tablestate", version: "1", service },
      attributes: {
        pipelineId: { type: "string", required: true },
        table: { type: "string", required: true },
        phase: { type: "string", required: true },
        snapshotRowsDone: { type: "number" },
        snapshotRowsEstimate: { type: "number" },
        lastSrcPos: { type: "string" },
        lastAppliedAt: { type: "string" },
        message: { type: "string" },
        updatedAt: { type: "string", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["pipelineId"], template: "PIPE#${pipelineId}", casing: "none" }, sk: { field: "sk", composite: ["table"], template: "TABLE#${table}", casing: "none" } },
      },
    },
    config,
  );

  const Metric = new Entity(
    {
      model: { entity: "metric", version: "1", service },
      attributes: {
        pipelineId: { type: "string", required: true },
        at: { type: "string", required: true },
        lagSeconds: { type: "number", required: true },
        rowsPerMinute: { type: "number", required: true },
        eventsApplied: { type: "number", required: true },
        ttl: { type: "number", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["pipelineId"], template: "PIPE#${pipelineId}", casing: "none" }, sk: { field: "sk", composite: ["at"], template: "METRIC#${at}", casing: "none" } },
      },
    },
    config,
  );

  const ApplyError = new Entity(
    {
      model: { entity: "applyerror", version: "1", service },
      attributes: {
        pipelineId: { type: "string", required: true },
        errorId: { type: "string", required: true },
        at: { type: "string", required: true },
        table: { type: "string" },
        kind: { type: "string", required: true },
        message: { type: "string", required: true },
        ttl: { type: "number", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["pipelineId"], template: "PIPE#${pipelineId}", casing: "none" }, sk: { field: "sk", composite: ["at", "errorId"], template: "ERR#${at}#${errorId}", casing: "none" } },
      },
    },
    config,
  );

  const Validation = new Entity(
    {
      model: { entity: "validation", version: "1", service },
      attributes: {
        pipelineId: { type: "string", required: true },
        validationId: { type: "string", required: true },
        at: { type: "string", required: true },
        status: { type: ["pending", "done", "failed"] as const, required: true },
        commandId: { type: "string", required: true },
        tables: { type: "any" },
        message: { type: "string" },
        completedAt: { type: "string" },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["pipelineId"], template: "PIPE#${pipelineId}", casing: "none" }, sk: { field: "sk", composite: ["at", "validationId"], template: "VALID#${at}#${validationId}", casing: "none" } },
        byId: { index: "gsi1", pk: { field: "gsi1pk", composite: ["validationId"], template: "VALID#${validationId}", casing: "none" }, sk: { field: "gsi1sk", composite: [], template: "VALID", casing: "none" } },
      },
    },
    config,
  );

  const Audit = new Entity(
    {
      model: { entity: "audit", version: "1", service },
      attributes: {
        orgId: { type: "string", required: true },
        auditId: { type: "string", required: true },
        at: { type: "string", required: true },
        actorType: { type: ["user", "token", "agent", "system"] as const, required: true },
        actorId: { type: "string", required: true },
        actorName: { type: "string" },
        channel: { type: ["ui", "api", "mcp", "agent", "system"] as const, required: true },
        action: { type: "string", required: true },
        target: { type: "string" },
        args: { type: "any" },
        outcome: { type: ["ok", "denied", "error", "pending_confirmation"] as const, required: true },
        message: { type: "string" },
        ttl: { type: "number", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["orgId"], template: "ORG#${orgId}", casing: "none" }, sk: { field: "sk", composite: ["at", "auditId"], template: "AUDIT#${at}#${auditId}", casing: "none" } },
      },
    },
    config,
  );

  const Command = new Entity(
    {
      model: { entity: "command", version: "1", service },
      attributes: {
        agentId: { type: "string", required: true },
        commandId: { type: "string", required: true },
        orgId: { type: "string", required: true },
        at: { type: "string", required: true },
        type: { type: "string", required: true },
        payload: { type: "any", required: true },
        status: { type: ["pending", "sent", "done", "failed"] as const, required: true },
        result: { type: "any" },
        completedAt: { type: "string" },
        ttl: { type: "number", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["agentId"], template: "AGENT#${agentId}", casing: "none" }, sk: { field: "sk", composite: ["at", "commandId"], template: "CMD#${at}#${commandId}", casing: "none" } },
        byId: { index: "gsi1", pk: { field: "gsi1pk", composite: ["commandId"], template: "CMD#${commandId}", casing: "none" }, sk: { field: "gsi1sk", composite: [], template: "CMD", casing: "none" } },
      },
    },
    config,
  );

  const Confirmation = new Entity(
    {
      model: { entity: "confirmation", version: "1", service },
      attributes: {
        confirmationId: { type: "string", required: true },
        orgId: { type: "string", required: true },
        tokenId: { type: "string", required: true },
        tool: { type: "string", required: true },
        args: { type: "any", required: true },
        summary: { type: "string", required: true },
        expiresAt: { type: "string", required: true },
        ttl: { type: "number", required: true },
      },
      indexes: {
        primary: { pk: { field: "pk", composite: ["confirmationId"], template: "CONFIRM#${confirmationId}", casing: "none" }, sk: { field: "sk", composite: [], template: "META", casing: "none" } },
      },
    },
    config,
  );

  return { Org, User, ApiToken, Agent, Connection, Pipeline, TableState, Metric, ApplyError, Validation, Audit, Command, Confirmation };
}

export type Entities = ReturnType<typeof createEntities>;
