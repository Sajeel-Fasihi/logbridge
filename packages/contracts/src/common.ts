import { z } from "zod";

/** Prefixed, URL-safe ids, e.g. `pipe_01J...`. The prefix makes ids self-describing in logs and MCP output. */
export const idSchema = (prefix: string) =>
  z
    .string()
    .regex(new RegExp(`^${prefix}_[A-Za-z0-9]{8,40}$`), `must look like ${prefix}_<id>`);

export const OrgId = idSchema("org");
export const UserId = idSchema("usr");
export const AgentId = idSchema("agt");
export const ConnectionId = idSchema("conn");
export const PipelineId = idSchema("pipe");
export const TokenId = idSchema("tok");

export const IsoDateTime = z.iso.datetime({ offset: true });

/** Source/destination object names. Kept permissive (quoted identifiers allowed) but bounded. */
export const Identifier = z.string().min(1).max(255);

/** `schema.table` as used for table-state keys and include lists. */
export const QualifiedTableName = z
  .string()
  .regex(/^[^.\s]+\.[^.\s]+$/, "must be schema.table");

export const Channel = z.enum(["ui", "api", "mcp", "agent", "system"]);
export type Channel = z.infer<typeof Channel>;

export const TokenScope = z.enum(["read", "write"]);
export type TokenScope = z.infer<typeof TokenScope>;

/** Standard error envelope for every REST error response. */
export const ApiError = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;
