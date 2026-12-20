import { z } from "zod";
export const verificationWorkerRequestSchema = z.object({
  version: z.literal(1), id: z.string().uuid(), executable: z.string().min(1), args: z.array(z.string()),
  cwd: z.string().min(1), executableSha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const verificationWorkerExitSchema = z.object({
  version: z.literal(1), id: z.string().uuid(), exitCode: z.number().int().nullable(), signal: z.string().nullable(),
  issue: z.string().max(4000).optional(),
}).strict();
export type VerificationWorkerExit = z.infer<typeof verificationWorkerExitSchema>;
