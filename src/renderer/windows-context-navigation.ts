import type { ContextView, ContextPack, KnowledgeNote } from "../shared/windows-context";
import type { WindowsRecordIntent } from "../shared/windows-navigation";
export function resolveContextNavigation(view: ContextView, projectId: string, intent: WindowsRecordIntent): { kind: "note"; record: KnowledgeNote } | { kind: "pack"; record: ContextPack } {
  if (intent.kind === "note") { const record = view.notes.find(note => note.id === intent.id && note.projectId === projectId); if (!record) throw Error("原知识记录已不存在或不属于这个项目。"); return { kind: "note", record }; }
  if (intent.kind === "pack") { const record = view.packs.find(pack => pack.id === intent.id && pack.projectId === projectId); if (!record) throw Error("原资料包已不存在或不属于这个项目。"); return { kind: "pack", record }; }
  throw Error("资料导航缺少明确的记录类型。");
}
