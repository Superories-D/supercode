import { z } from "zod";
import { workbenchFingerprint } from "./windows-workbench-store";
import type { WindowsWorkbenchState } from "../shared/windows-workbench";
import type { ContextState } from "../shared/windows-context";
import type { WindowsDeliveriesView } from "../shared/windows-deliveries";
import type { WindowsMilestonesView } from "../shared/windows-milestones";
import type { WindowsMigrationDomains, MigrationDomainsSnapshot, MigrationSealedRef } from "../shared/windows-migration";
import type { WindowsPackageFile } from "../shared/windows-packages";

type SealedSource = { directory: string; files: WindowsPackageFile[]; entry: { id: string; projectId: string; manifestSha256: string; status: string } };
interface Sources {
  workbench(): Promise<WindowsWorkbenchState>;
  context(): Promise<ContextState & { issue?: string }>;
  deliveries(): Promise<WindowsDeliveriesView>;
  milestones(projectId: string): Promise<WindowsMilestonesView>;
  delivery(ref: { id: string; manifestSha256: string }): Promise<SealedSource>;
  milestone(ref: { id: string; manifestSha256: string }): Promise<SealedSource>;
}
/** Backups use complete owner records, not renderer summaries. Two reads avoid
 * presenting a collection that changed while its individual stores were read. */
export function windowsMigrationSources(sources: Sources): Pick<WindowsMigrationDomains, "snapshot" | "sealedSource"> {
  const collect = async (projectId: string): Promise<MigrationDomainsSnapshot> => {
    const [workspace, context, deliveries, milestones] = await Promise.all([
      sources.workbench(), sources.context(), sources.deliveries(), sources.milestones(projectId),
    ]);
    const issue = context.issue || deliveries.issue || milestones.issue || milestones.packages.issue;
    if (issue) throw Error(issue);
    const project = workspace.projects.find(project => project.id === projectId);
    if (!project || project.migration?.phase === "reserved") throw Error("备份项目尚不存在或仍在恢复中，请先核对项目记录。");
    const items = workspace.items.filter(item => item.projectId === projectId), itemIds = new Set(items.map(item => item.id));
    const sealed: MigrationSealedRef[] = [
      ...deliveries.entries.filter(entry => entry.projectId === projectId && entry.status === "ready").map(entry => ({ kind: "delivery" as const, id: entry.id, manifestSha256: entry.manifestSha256, projectId, title: entry.title })),
      ...milestones.packages.entries.filter(entry => entry.projectId === projectId && entry.status === "ready").map(entry => ({ kind: "milestone" as const, id: entry.id, manifestSha256: entry.manifestSha256, projectId, title: entry.title })),
    ].sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`));
    const content = {
      project, items, versions: workspace.versions.filter(version => itemIds.has(version.itemId)),
      notes: context.notes.filter(note => note.projectId === projectId), packs: context.packs.filter(pack => pack.projectId === projectId), sealed,
    };
    return structuredClone({ ...content, revision: workbenchFingerprint(content) });
  };
  return {
    async snapshot(projectId) {
      z.string().uuid().parse(projectId); const first = await collect(projectId), second = await collect(projectId);
      if (first.revision !== second.revision) throw Error("项目记录在汇总期间发生变化，请重新预览备份。");
      return second;
    },
    async sealedSource(reference) {
      const source = await (reference.kind === "delivery" ? sources.delivery(reference) : sources.milestone(reference));
      if (source.entry.id !== reference.id || source.entry.projectId !== reference.projectId || source.entry.manifestSha256 !== reference.manifestSha256 || source.entry.status !== "ready") throw Error("备份中的封存来源与原项目身份不一致。");
      return { directory: source.directory, files: source.files };
    },
  };
}
