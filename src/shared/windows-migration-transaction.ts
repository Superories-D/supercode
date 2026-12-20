import { z } from "zod";
import { migrationRestorePlanSchema } from "./windows-migration";
const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/);
export const migrationReserveSchema = z.object({requestId:id,expectedRevision:z.number().int().nonnegative(),plan:migrationRestorePlanSchema,fingerprint:digest}).strict();
export const migrationPublishSchema = migrationReserveSchema.omit({expectedRevision:true});
export const contextMigrationReceiptSchema = z.object({requestId:id,sourceRequestId:id,fingerprint:digest,inputFingerprint:digest,projectId:id,noteIds:z.array(id).max(2000),packIds:z.array(id).max(100)}).strict();
export type ContextMigrationReceipt=z.infer<typeof contextMigrationReceiptSchema>;
