import {newJobInputSchema} from "../shared/new-job";
import {subagentPolicySchema} from "../shared/subagents";
import {providerSchema} from "../shared/providers";
import path from "node:path";
import { z } from "zod";
import { GOAL_OBJECTIVE_MAX_LENGTH } from "../shared/goal";
import { deliveryChecksSchema } from "../shared/delivery";
export const goalObjectiveSchema = z
  .string()
  .trim()
  .min(1)
  .max(GOAL_OBJECTIVE_MAX_LENGTH);
const text = z.string().max(10000);
// Current CLI catalogs define reasoning effort as a string, including model-specific levels.
const effort = z
  .string()
  .max(20)
  .regex(/^(?:[a-z][a-z0-9_-]*)?$/);
const absolute = z
  .string()
  .min(1)
  .max(32700)
  .refine((p) => path.isAbsolute(p), "必须使用绝对路径");
export const attachmentsSchema = z
  .array(
    z
      .object({
        type: z.enum(["localImage", "mention"]),
        path: absolute,
        name: z.string().max(300),
      })
      .strict(),
  )
  .max(20);
export const chatSendSchema = z
  .object({
    id: z.string().uuid(),
    text: z.string().trim().min(1).max(100000),
    attachments: attachmentsSchema.default([]),
    action: z.enum(["send", "queue", "steer"]).default("send"),
    model: z.string().max(200).optional(),
    effort: effort.optional(),
    review: z.boolean().optional(),
    provider: providerSchema.optional(),
    planMode: z.boolean().optional(),
    multiAgent: z.boolean().optional(),
    subagentPolicy: subagentPolicySchema.optional(),
    serviceTier: z.string().max(50).optional(),
  })
  .strict();
export const chatSwitchProviderSchema = z
  .object({
    id: z.string().uuid(),
    provider: providerSchema,
    model: z.string().trim().max(200).optional(),
    effort: effort.optional(),
  })
  .strict();
export const chatServiceTierSchema = z
  .object({
    id: z.string().uuid(),
    serviceTier: z.enum(["fast", "default", "auto"]),
  })
  .strict();
export const newJobSchema = newJobInputSchema.extend({cwd:absolute,attachments:attachmentsSchema.optional()});
export const settingsSchema = z
  .object({
    antigravityCliPath: z.string().min(1).max(32700).optional(),
    maxConcurrentTasks: z.number().int().min(1).max(8).optional(),
    accountSelection: z.enum(["smart", "roundRobin"]).optional(),
    resetWarmupEnabled: z.boolean().optional(),
    cliPath: z.string().min(1).max(32700),
    desktopPath: z.string().max(32700),
    pollSeconds: z.number().int().min(10).max(300),
    retrySeconds: z.number().int().min(30).max(3600),
    resumePrompt: z.string().min(1).max(10000),
    desktop: z
      .object({
        editorSelector: text.min(1),
        sendSelector: text.min(1),
        stopSelector: text.min(1),
        threadSelector: text.min(1),
        projectSelector: text,
      })
      .strict(),
  })
  .strict();
export const idSchema = z.string().uuid();
export const deliverySaveSchema = z.object({id: idSchema, revision: z.number().int().min(0), checks: deliveryChecksSchema}).strict();
export const sessionScanSchema = z
  .object({ home: absolute.optional(), threadId: idSchema.optional() })
  .strict();
export const sessionAttachSchema = z
  .object({
    id: idSchema,
    strategy: z.enum(["quota", "now"]),
    mode: z.enum(["cli", "desktop"]),
    allowStop: z.boolean(),
  })
  .strict();
export const controlSchema = z
  .object({ id: idSchema, action: z.enum(["pause", "resume", "cancel"]) })
  .strict();
export const loginSchema = z
  .object({ label: z.string().max(100), device: z.boolean() })
  .strict();
export const accountSchema = z
  .object({
    expiresAt: z.number().int().min(0).max(8640000000000).nullable().optional(),
    limitMode: z.enum(["auto", "fiveHour", "weeklyOnly"]).optional(),
    fastMode: z.boolean().optional(),
    id: idSchema,
    enabled: z.boolean().optional(),
    label: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
