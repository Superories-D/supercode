import type { TaskAnnotation } from "./windows-task-query";

export function annotationSignature(annotation?: TaskAnnotation) {
  return annotation ? JSON.stringify([annotation.notes, annotation.labels, annotation.updatedAt]) : "";
}

export function taskLabels(input: string | string[]): string[] {
  const values = typeof input === "string" ? input.split(/[,，\n]/) : input;
  if (values.some(value => typeof value !== "string" || value.trim().length > 32 || /[\u0000-\u001f]/.test(value.trim()))) throw new Error("每个标签最多 32 个字符，不能包含控制字符");
  const unique = new Map<string, string>();
  for (const value of values) {
    const label = value.trim();
    if (label) unique.set(label.normalize("NFKC").toLowerCase(), label);
  }
  if (unique.size > 8) throw new Error("每个会话最多 8 个标签");
  return [...unique.values()];
}

export interface TaskNoteDraft { version: 1; id: string; notes: string; labels: string; base: string; }
export const taskNoteDraftKey = (id: string) => `relay.windows.note-draft.v1.${id}`;
export function parseTaskNoteDraft(raw: string | null, id: string): TaskNoteDraft | undefined {
  if (!raw || raw.length > 30000) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const data = value as Record<string, unknown>;
    if (data.version !== 1 || data.id !== id || typeof data.notes !== "string" || data.notes.length > 8000 || typeof data.labels !== "string" || data.labels.length > 512 || typeof data.base !== "string" || data.base.length > 12000) return undefined;
    return { version: 1, id, notes: data.notes, labels: data.labels, base: data.base };
  } catch { return undefined; }
}
