import { z } from "zod";

export const DependencyHealth = z.object({
  name: z.string(),
  ok: z.boolean(),
  latencyMs: z.number().min(0).optional(),
  message: z.string().optional(),
});

export const HealthResponse = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.literal("logbridge-api"),
  version: z.string(),
  time: z.iso.datetime({ offset: true }),
  dependencies: z.array(DependencyHealth),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
