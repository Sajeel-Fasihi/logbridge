import { createHash, randomBytes } from "node:crypto";
import type { z } from "zod";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Random base62 string. 20 chars = ~119 bits. */
export function randomId(len = 20): string {
  const bytes = randomBytes(len * 2);
  let out = "";
  for (let i = 0; i < bytes.length && out.length < len; i++) {
    const b = bytes[i]!;
    if (b < 248) out += ALPHABET[b % 62]; // rejection sampling keeps the distribution uniform
  }
  return out.length === len ? out : out + randomId(len - out.length);
}

export const newId = (prefix: string) => `${prefix}_${randomId(20)}`;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Secrets: `lb_pat_` for API tokens, `lb_agt_` for agent tokens. Stored only as sha256. */
export const newSecret = (prefix: "lb_pat" | "lb_agt") => `${prefix}_${randomId(40)}`;

/** Typed API error mapped to the ApiError envelope by the app's onError handler. */
export class ApiProblem extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 503,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new ApiProblem(404, "not_found", `${what} not found`);
export const forbidden = (message: string) => new ApiProblem(403, "forbidden", message);
export const conflict = (message: string) => new ApiProblem(409, "conflict", message);

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw new ApiProblem(
      400,
      "invalid_request",
      "Request validation failed",
      r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return r.data;
}

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

export const epochSeconds = (d: Date) => Math.floor(d.getTime() / 1000);
export const DAY = 86_400;
