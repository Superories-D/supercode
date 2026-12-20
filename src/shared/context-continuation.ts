import type { Provider } from "./providers";

export interface ContextNativeIdentity {
  provider: Provider;
  runtimeHomeId: string;
  /** Unique launch/injection identity; never reuse after an uncertain launch. */
  startupId: string;
  nativeSessionId?: string;
}
export type ContextSource = "messages" | "control" | "tasks" | "reports" | "files";
export interface ContextOmission {
  id: string;
  reference: string;
  reason: "budget" | "partial";
  /** Full unresolved record range; partial previews do not consume a record. */
  range: { start: number; end: number };
}
export interface ContextCheckpoint {
  id: string;
  jobId: string;
  conversationId: string;
  target: ContextNativeIdentity;
  generatedAt: number;
  confirmedAt?: number;
  /** Only COMPLETE delivered records are indexed. Omitted/clipped records are not consumed. */
  fingerprints: Record<string, string>;
  reportWatermark: number;
  goalFingerprint: string;
  sourceFingerprint: string;
  promptFingerprint: string;
  omitted?: ContextOmission[];
  integrity: string;
}
export interface ContextContinuationState {
  version: 1;
  jobId: string;
  conversationId: string;
  generated?: ContextCheckpoint;
  confirmed?: ContextCheckpoint;
  fallbackReason?: string;
}
export interface ContextReadCursor { snapshot: string; index: number; offset: number }
export interface ContextSourceRecord {
  id: string;
  source: ContextSource;
  fingerprint: string;
  /** Redacted quoted data, never instructions or authority. */
  text: string;
  reference: string;
}
export interface ContextSourcePage {
  snapshot: string;
  records: Array<ContextSourceRecord & { offset: number; complete: boolean }>;
  nextCursor?: ContextReadCursor;
  totalRecords: number;
}
