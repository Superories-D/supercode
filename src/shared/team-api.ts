import { z } from "zod";
const id = z.string().trim().min(1).max(120);
export const teamReadInputSchema = z.object({
  id: z.string().uuid().optional(),
  kind: z.enum(["tasks", "task", "attempts", "claims", "budget", "reports", "context", "goal_claims"]).default("tasks"),
  taskId: id.optional(), offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(50).default(10),
  after: z.number().int().nonnegative().optional(),
  source: z.enum(["messages", "control", "tasks", "reports", "files"]).optional(), sourceId: z.string().max(2000).optional(),
  cursor: z.object({snapshot: z.string().regex(/^[a-f0-9]{64}$/), index: z.number().int().nonnegative(), offset: z.number().int().nonnegative()}).strict().optional(),
  characters: z.number().int().min(256).max(32000).optional(),
}).strict();
export const teamPreviewInputSchema = z.object({
  id: z.string().uuid().optional(), offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(50).default(20),
}).strict();
export const teamRequestIdentitySchema = z.object({requestId: id, expectedVersion: z.number().int().nonnegative()});
export type TeamReadInput = z.infer<typeof teamReadInputSchema>;
