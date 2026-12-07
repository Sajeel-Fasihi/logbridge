import { sign, verify } from "hono/jwt";
import type { Channel, TokenScope } from "@logbridge/contracts";

/** Who is calling. Every service method takes one; every audit entry records it. */
export interface Principal {
  kind: "user" | "token" | "agent";
  orgId: string;
  /** userId, tokenId or agentId */
  actorId: string;
  actorName?: string;
  scope: TokenScope;
  channel: Channel;
}

export interface SessionClaims {
  userId: string;
  orgId: string;
  email: string;
}

/**
 * Pluggable user authentication. Week 1: local dev sign-in issuing HS256 JWTs. Week 2: Cognito (verify the
 * Cognito ID token, map `sub` to a user). Routes only ever see Principal, never the provider.
 */
export interface AuthProvider {
  issue(claims: SessionClaims): Promise<string>;
  verify(token: string): Promise<SessionClaims | null>;
}

export class DevJwtAuthProvider implements AuthProvider {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds = 12 * 3600,
  ) {}

  async issue(claims: SessionClaims): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return sign({ ...claims, iat: now, exp: now + this.ttlSeconds, iss: "logbridge-dev" }, this.secret, "HS256");
  }

  async verify(token: string): Promise<SessionClaims | null> {
    try {
      const p = await verify(token, this.secret, "HS256");
      if (p.iss !== "logbridge-dev" || typeof p.userId !== "string" || typeof p.orgId !== "string") return null;
      return { userId: p.userId, orgId: p.orgId, email: String(p.email) };
    } catch {
      return null;
    }
  }
}

/** Fixed-window per-actor rate limit (MCP safety rule 6). In-process now; DynamoDB/API Gateway in AWS. */
export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
  ) {}

  /** Returns seconds until reset when over the limit, else 0. */
  hit(key: string, now = Date.now()): number {
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      if (this.windows.size > 10_000) this.gc(now);
      return 0;
    }
    w.count++;
    return w.count > this.limit ? Math.ceil((w.start + this.windowMs - now) / 1000) : 0;
  }

  private gc(now: number) {
    for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
  }
}
