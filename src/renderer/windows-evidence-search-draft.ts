import { z } from "zod";
import { evidenceBookmarkInputSchema, evidenceRemoveInputSchema } from "../shared/windows-evidence-search";
export const evidencePendingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("bookmark"), input: evidenceBookmarkInputSchema }).strict(),
  z.object({ kind: z.literal("remove"), input: evidenceRemoveInputSchema }).strict(),
]);
export type EvidencePending = z.infer<typeof evidencePendingSchema>;
export const evidenceNoteSchema = z.object({ key: z.string().min(1).max(400), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), note: z.string().max(4000) }).strict();
export type EvidenceNote = z.infer<typeof evidenceNoteSchema>;
export const evidenceNotesSchema = z.array(evidenceNoteSchema).max(100).refine(values => new Set(values.map(value => value.key)).size === values.length);
export function evidenceNoteFor(notes: EvidenceNote[], key: string, fingerprint: string) { const draft = notes.find(value => value.key === key); return { current: draft?.fingerprint === fingerprint ? draft : undefined, stale: draft && draft.fingerprint !== fingerprint ? draft : undefined }; }
