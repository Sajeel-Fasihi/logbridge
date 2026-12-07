import { z } from "zod";
import { QualifiedTableName } from "./common.ts";

/**
 * One line of a batch file (gzip NDJSON) written by the agent. This is a data-plane format: it never leaves the
 * customer network and is never sent through the control plane or MCP. It is defined here so the TS e2e compare
 * scripts and the Java agent agree on one shape (the agent mirrors it in ChangeEvent.java).
 */
export const ChangeOp = z.enum(["r", "c", "u", "d"]); // r = snapshot read, c = insert, u = update, d = delete

/**
 * Source log position, encoded as a fixed-width string so plain string comparison orders events correctly.
 * Postgres: 20-digit commit part + 20-digit change LSN (40 digits). Snapshot rows use all zeros.
 */
export const SrcPos = z.string().regex(/^[0-9]{40}$/);

export const ChangeEvent = z.object({
  op: ChangeOp,
  table: QualifiedTableName,
  key: z.record(z.string(), z.unknown()),
  after: z.record(z.string(), z.unknown()).nullable(),
  srcPos: SrcPos,
  tsMs: z.number().int(),
});
export type ChangeEvent = z.infer<typeof ChangeEvent>;
