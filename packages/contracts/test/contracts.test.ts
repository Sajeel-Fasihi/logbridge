import { describe, expect, it } from "vitest";
import {
  AgentSyncRequest,
  ChangeEvent,
  ConnectionInput,
  PipelineInput,
  SnowflakeDestinationSettings,
} from "../src/index.ts";

describe("ConnectionInput", () => {
  it("accepts a postgres source and applies defaults", () => {
    const c = ConnectionInput.parse({
      type: "postgres_source",
      name: "orders db",
      agentId: "agt_abc12345",
      settings: { host: "db", database: "app", user: "replicator", passwordEnv: "PG_SOURCE_PASSWORD" },
    });
    expect(c.type).toBe("postgres_source");
    if (c.type === "postgres_source") {
      expect(c.settings.port).toBe(5432);
      expect(c.settings.sslMode).toBe("disable");
    }
  });

  it("rejects an inline password: secrets are env var names only", () => {
    const r = ConnectionInput.safeParse({
      type: "postgres_source",
      name: "x",
      agentId: "agt_abc12345",
      settings: { host: "db", database: "app", user: "u", passwordEnv: "hunter2!" },
    });
    expect(r.success).toBe(false);
  });

  it("strips unknown keys such as a stray `password` field", () => {
    const c = ConnectionInput.parse({
      type: "postgres_destination",
      name: "target",
      agentId: "agt_abc12345",
      settings: { host: "t", database: "d", user: "u", passwordEnv: "PG_TARGET_PASSWORD", password: "secret" },
    });
    expect(JSON.stringify(c)).not.toContain("secret");
  });
});

describe("SnowflakeDestinationSettings", () => {
  it("defaults match the product spec", () => {
    const s = SnowflakeDestinationSettings.parse({
      account: "myorg-myaccount",
      user: "LOGBRIDGE",
      auth: { method: "key_pair", privateKeyPath: "/secrets/rsa_key.p8" },
      role: "LOGBRIDGE_ROLE",
      warehouse: "LOAD_WH",
      database: "RAW",
      schema: "PUBLIC",
    });
    expect(s.staging).toEqual({ kind: "table_stage" });
    expect(s.identifierCase).toBe("preserve");
    expect(s.timestampType).toBe("TIMESTAMP_NTZ");
    expect(s.queryTag).toBe("logbridge");
  });

  it("rejects a bare account locator", () => {
    expect(SnowflakeDestinationSettings.shape.account.safeParse("xy12345").success).toBe(false);
  });
});

describe("PipelineInput", () => {
  it("fills option defaults (30 s / 50k events / hard delete)", () => {
    const p = PipelineInput.parse({
      name: "orders to warehouse",
      sourceConnectionId: "conn_src12345",
      destinationConnectionId: "conn_dst12345",
      tables: [{ table: "public.orders" }],
    });
    expect(p.options).toMatchObject({
      batchIntervalSeconds: 30,
      maxEventsPerBatch: 50_000,
      deleteMode: "hard",
      changeHistory: false,
      createMissingTables: true,
    });
  });

  it("requires schema-qualified table names", () => {
    const r = PipelineInput.safeParse({
      name: "p",
      sourceConnectionId: "conn_src12345",
      destinationConnectionId: "conn_dst12345",
      tables: [{ table: "orders" }],
    });
    expect(r.success).toBe(false);
  });
});

describe("ChangeEvent", () => {
  it("srcPos is fixed width so string order equals log order", () => {
    const a = "0".repeat(20) + "00000000000023456789";
    const b = "00000000000000000001" + "00000000000000000002";
    expect(ChangeEvent.shape.srcPos.parse(a)).toBe(a);
    expect(a < b).toBe(true);
    expect(ChangeEvent.shape.srcPos.safeParse("123").success).toBe(false);
  });
});

describe("AgentSyncRequest", () => {
  it("accepts a bare heartbeat", () => {
    const r = AgentSyncRequest.parse({ agentVersion: "0.1.0", sentAt: "2026-12-08T10:00:00Z" });
    expect(r.pipelines).toEqual([]);
    expect(r.metrics).toEqual([]);
  });
});
