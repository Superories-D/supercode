import { z } from "zod";
import { windowsWorkLocationSchema, type WindowsWorkLocation } from "./windows-workviews";
const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), revision = z.number().int().nonnegative();
export const evidenceKinds = ["goal", "run", "review", "decision", "knowledge", "context-file", "verification", "delivery", "baseline", "handoff"] as const;
export type EvidenceKind = typeof evidenceKinds[number];
export interface EvidenceSearchDocument { key: string; source: string; kind: EvidenceKind; projectId: string; workId?: string; runId?: string; title: string; body: string; updatedAt: number; archived: boolean; fingerprint: string; location: WindowsWorkLocation; }
export type EvidenceSearchDraft = Omit<EvidenceSearchDocument, "source" | "fingerprint">;
export const evidenceSearchInputSchema = z.object({ query: z.string().trim().min(1).max(500), projectId: id.optional(), kinds: z.array(z.enum(evidenceKinds)).max(evidenceKinds.length).default([]), includeArchived: z.boolean().default(false) }).strict();
export type EvidenceSearchInput = z.infer<typeof evidenceSearchInputSchema>;
export interface EvidenceSearchHit extends Omit<EvidenceSearchDocument, "body"> { excerpt: string; score: number; }
export interface EvidenceSearchPage { id: string; input: EvidenceSearchInput; checkedAt: number; fingerprint: string; total: number; offset: number; pageSize: number; hits: EvidenceSearchHit[]; sources: { id: string; label: string; count: number; issue?: string }[]; complete: boolean; }
export interface EvidenceSearchDetail { state: "current" | "changed" | "missing"; document?: EvidenceSearchDocument; expectedFingerprint: string; }
export const evidenceBookmarkSchema = z.object({ id, key: z.string().min(1).max(400), projectId: id, title: z.string().min(1).max(300), fingerprint: digest, kind: z.enum(evidenceKinds), location: windowsWorkLocationSchema, note: z.string().max(4000), createdAt: z.number().finite().nonnegative(), updatedAt: z.number().finite().nonnegative() }).strict();
export const evidenceSearchStateSchema = z.object({ version: z.literal(1), revision, bookmarks: z.array(evidenceBookmarkSchema).max(1000), receipts: z.array(z.object({ requestId: id, fingerprint: digest, resultId: id.optional() }).strict()).max(4000) }).strict();
export type EvidenceSearchState = z.infer<typeof evidenceSearchStateSchema>;
export const evidenceBookmarkInputSchema = z.object({ requestId: id, expectedRevision: revision, key: z.string().min(1).max(400), fingerprint: digest, note: z.string().max(4000).default("") }).strict();
export type EvidenceBookmarkInput = z.infer<typeof evidenceBookmarkInputSchema>;
export const evidenceRemoveInputSchema = z.object({ id, requestId: id, expectedRevision: revision }).strict();
