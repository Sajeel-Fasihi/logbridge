import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiRequestError, session, setUnauthorizedHandler } from "@/lib/api";
import { mockApi } from "./render";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("api client", () => {
  it("sends the session token and marks requests as coming from the UI (audited as channel ui)", async () => {
    session.set("sess_123");
    const calls = mockApi(() => ({ body: { agents: [] } }));
    await api.agents();
    expect(calls[0]!.headers.authorization).toBe("Bearer sess_123");
    expect(calls[0]!.headers["x-logbridge-client"]).toBe("web");
  });

  it("turns the error envelope into ApiRequestError", async () => {
    mockApi(() => ({ status: 400, body: { error: { code: "invalid_request", message: "bad", details: [{ path: ["name"], message: "required" }] } } }));
    const e = await api.createAgent("").catch((x) => x);
    expect(e).toBeInstanceOf(ApiRequestError);
    expect(e.code).toBe("invalid_request");
    expect(e.status).toBe(400);
  });

  it("clears the session on 401 and calls the handler", async () => {
    session.set("expired");
    const onUnauth = vi.fn();
    setUnauthorizedHandler(onUnauth);
    mockApi(() => ({ status: 401, body: { error: { code: "unauthorized", message: "Invalid or expired token" } } }));
    await expect(api.pipelines()).rejects.toThrow(/expired/);
    expect(session.get()).toBeNull();
    expect(onUnauth).toHaveBeenCalledOnce();
  });

  it("returns null when no validation has run", async () => {
    mockApi(() => ({ status: 404, body: { error: { code: "not_found", message: "No validation" } } }));
    expect(await api.latestValidation("pipe_12345678")).toBeNull();
  });
});
