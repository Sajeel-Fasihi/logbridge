import { describe, expect, it } from "vitest";
import { buildSettings, defaultValues, validateConnection, visibleFields } from "@/lib/connection-form";
import { formatLag, timeAgo } from "@/lib/utils";

const agentId = "agt_abcdefgh1234";

describe("connection form", () => {
  it("builds nested Snowflake settings and only shows fields for the chosen auth method", () => {
    const v = { ...defaultValues("snowflake_destination"), account: "myorg-acct", user: "LB", "auth.privateKeyPath": "/k.p8", role: "R", warehouse: "WH", database: "DB", schema: "S" };
    expect(visibleFields("snowflake_destination", v).map((f) => f.key)).not.toContain("auth.passwordEnv");
    const settings = buildSettings("snowflake_destination", v);
    expect(settings.auth).toEqual({ method: "key_pair", privateKeyPath: "/k.p8" });
    expect(settings.staging).toEqual({ kind: "table_stage" });
    expect(settings.maxFileSizeMb).toBe(100);
    expect(validateConnection({ type: "snowflake_destination", name: "sf", agentId, settings }).ok).toBe(true);

    const pw = buildSettings("snowflake_destination", { ...v, "auth.method": "password" });
    expect(pw.auth).toEqual({ method: "password", passwordEnv: "SNOWFLAKE_PASSWORD" });
  });

  it("drops empty optional fields and converts numbers", () => {
    const s = buildSettings("postgres_source", { ...defaultValues("postgres_source"), host: "db", database: "shop", user: "rep" });
    expect(s).toEqual({ host: "db", port: 5432, database: "shop", user: "rep", passwordEnv: "PG_SOURCE_PASSWORD", sslMode: "disable" });
  });

  it("reports contract errors by field (secrets must be env var names)", () => {
    const settings = buildSettings("postgres_source", { ...defaultValues("postgres_source"), host: "db", database: "shop", user: "rep", passwordEnv: "hunter2!" });
    const r = validateConnection({ type: "postgres_source", name: "", agentId, settings });
    expect(r.ok).toBe(false);
    expect(Object.keys(r.errors)).toEqual(expect.arrayContaining(["name", "passwordEnv"]));
    expect(r.errors.passwordEnv).toMatch(/environment variable/);
  });

  it("validates the Snowflake account format", () => {
    const v = { ...defaultValues("snowflake_destination"), account: "not an account", user: "LB", "auth.privateKeyPath": "/k", role: "R", warehouse: "W", database: "D", schema: "S" };
    const r = validateConnection({ type: "snowflake_destination", name: "sf", agentId, settings: buildSettings("snowflake_destination", v) });
    expect(r.errors.account).toMatch(/orgname-accountname/);
  });
});

describe("formatting", () => {
  it("formats lag and relative times", () => {
    expect(formatLag(null)).toBe("–");
    expect(formatLag(4.25)).toBe("4.3 s");
    expect(formatLag(125)).toBe("2 m 5 s");
    const now = Date.parse("2026-12-08T12:00:00Z");
    expect(timeAgo("2026-12-08T11:59:30Z", now)).toBe("30s ago");
    expect(timeAgo("2026-12-08T09:00:00Z", now)).toBe("3h ago");
    expect(timeAgo(undefined, now)).toBe("never");
  });
});
