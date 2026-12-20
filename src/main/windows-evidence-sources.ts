import type { WindowsWorkbenchView } from "../shared/windows-workbench";
import type { ContextView } from "../shared/windows-context";
import type { VerificationView } from "../shared/windows-verification";
import type { WindowsDeliveriesView, WindowsDeliveryManifest } from "../shared/windows-deliveries";
import type { BaselineState } from "../shared/windows-baselines";
import type { EvidenceSearchDraft } from "../shared/windows-evidence-search";
import type { EvidenceSearchProvider } from "./windows-evidence-search";

export function windowsEvidenceSources(options: {
  workbench: () => Promise<WindowsWorkbenchView>; context: () => Promise<ContextView>; verification: () => Promise<VerificationView>;
  deliveries: () => Promise<WindowsDeliveriesView>; delivery: (id: string, hash: string) => Promise<{ manifest: WindowsDeliveryManifest }>;
  baselines: () => Promise<BaselineState & { issue?: string }>;
}): EvidenceSearchProvider[] {
  return [
    { id: "work", label: "工作目标、固定执行与审阅决定", read: async () => {
      const view = await options.workbench(); if (view.issue) throw Error(view.issue); const documents: EvidenceSearchDraft[] = [];
      for (const item of view.items) {
        const base = { projectId: item.projectId, workId: item.id, archived: !!item.archivedAt || !!view.projects.find(project => project.id === item.projectId)?.archivedAt };
        const content = (value: typeof item | typeof item.runs[number]["frozen"]["item"]) => [value.title, value.brief, ...value.scope, ...value.exclusions, ...value.criteria.map(criterion => criterion.text), ...value.steps.map(step => `${step.title}\n${step.prompt}\n${step.criteria.map(criterion => criterion.text).join("\n")}`)].join("\n\n");
        documents.push({ ...base, key: `goal/${item.id}`, kind: "goal", title: item.title, body: content(item), updatedAt: item.updatedAt, location: { projectId: item.projectId, itemId: item.id, tab: "brief" } });
        for (const [index, run] of item.runs.entries()) documents.push({ ...base, key: `run/${run.id}`, kind: "run", runId: run.id, title: `${item.title} · ${index + 1}`, body: `${content(run.frozen.item)}\n\n${run.frozen.context.prompt}\n\n${run.fingerprint}`, updatedAt: run.createdAt, location: { projectId: item.projectId, itemId: item.id, runId: run.id, tab: "runs" } });
        for (const review of item.reviews) documents.push({ ...base, key: `review/${review.id}`, kind: "review", runId: review.runId, title: `${item.title} · ${review.outcome}`, body: [review.note, review.evidenceFingerprint, ...review.verificationEvidence.map(value => `${value.id} ${value.sha256}`), JSON.stringify(review.criteria)].join("\n"), updatedAt: review.createdAt, location: { projectId: item.projectId, itemId: item.id, runId: review.runId, tab: "review" } });
        for (const decision of item.decisions) documents.push({ ...base, key: `decision/${decision.id}`, kind: "decision", runId: decision.runId, title: decision.title, body: decision.detail, updatedAt: decision.createdAt, location: { projectId: item.projectId, itemId: item.id, runId: decision.runId, tab: "brief" } });
      } return documents;
    } },
    { id: "context", label: "已保存知识与已选资料正文", read: async () => {
      const view = await options.context(); if (view.issue) throw Error(view.issue); const documents: EvidenceSearchDraft[] = [];
      for (const note of view.notes) documents.push({ key: `note/${note.id}`, kind: "knowledge", projectId: note.projectId, workId: note.workId, title: note.title, body: [note.body, ...note.tags, ...note.sources.map(source => `${source.label} ${source.jobId}`)].join("\n"), updatedAt: note.updatedAt, archived: !!note.archivedAt, location: { projectId: note.projectId, itemId: note.workId, tab: "context" } });
      for (const pack of view.packs) {
        for (const [index, file] of pack.files.entries()) documents.push({ key: `pack/${pack.id}/file/${index}`, kind: "context-file", projectId: pack.projectId, title: file.path.slice(0, 300), body: `${pack.title}\n${file.sha256}\n${file.content}`, updatedAt: pack.createdAt, archived: !!pack.archivedAt, location: { projectId: pack.projectId, tab: "context" } });
        for (const note of pack.notes) documents.push({ key: `pack/${pack.id}/note/${note.id}`, kind: "knowledge", projectId: pack.projectId, workId: note.workId, title: note.title, body: `${pack.title}\n${note.body}`, updatedAt: pack.createdAt, archived: !!pack.archivedAt, location: { projectId: pack.projectId, itemId: note.workId, tab: "context" } });
      } return documents;
    } },
    { id: "verification", label: "程序验收摘要与来源指纹", read: async () => {
      const [view, work] = await Promise.all([options.verification(), options.workbench()]); if (view.issues.length || !view.available || work.issue) throw Error(view.issues.join("\n") || work.issue || "程序验收来源尚不可用"); const documents: EvidenceSearchDraft[] = [];
      for (const run of view.runs) { const item = work.items.find(item => item.id === run.association?.workId); if (!item) continue; documents.push({ key: run.id, kind: "verification", projectId: item.projectId, workId: item.id, runId: run.association?.runId, title: run.recipe.name, body: JSON.stringify({ recipe: run.recipe, status: run.status, issue: run.issue, source: run.source, sourceAfter: run.sourceAfter, evidenceSha256: run.evidenceSha256 }, null, 2), updatedAt: run.finishedAt ?? run.createdAt, archived: !!item.archivedAt, location: { projectId: item.projectId, itemId: item.id, runId: run.association?.runId, tab: "review" } }); } return documents;
    } },
    { id: "deliveries", label: "已封存交付清单", read: async () => {
      const view = await options.deliveries(); if (view.issue) throw Error(view.issue); const documents: EvidenceSearchDraft[] = [];
      for (const entry of view.entries.filter(entry => entry.status === "ready")) { const detail = await options.delivery(entry.id, entry.manifestSha256); documents.push({ key: entry.id, kind: "delivery", projectId: entry.projectId, workId: entry.workId, runId: entry.runId, title: entry.title, body: JSON.stringify(detail.manifest, null, 2), updatedAt: entry.sealedAt ?? entry.createdAt, archived: false, location: { projectId: entry.projectId, itemId: entry.workId, runId: entry.runId, tab: "review" } }); } return documents;
    } },
    { id: "baselines", label: "文件基线与变更审阅", read: async () => {
      const view = await options.baselines(); if (view.issue) throw Error(view.issue); return view.baselines.map(baseline => ({ key: baseline.id, kind: "baseline" as const, projectId: baseline.projectId, workId: baseline.itemId, runId: baseline.runId, title: baseline.title, body: JSON.stringify({ fingerprint: baseline.fingerprint, files: baseline.files.map(({ path, sha256, status }) => ({ path, sha256, status })), decisions: view.decisions.filter(decision => decision.baselineId === baseline.id) }, null, 2), updatedAt: Math.max(baseline.createdAt, ...view.decisions.filter(decision => decision.baselineId === baseline.id).map(decision => decision.createdAt)), archived: !!baseline.archivedAt, location: { projectId: baseline.projectId, itemId: baseline.itemId, runId: baseline.runId, tab: "review" as const } }));
    } },
  ];
}
