import type { WindowsDeliveryEntry, WindowsDeliveryManifest } from "../shared/windows-deliveries";

/** WorkActions accepts 12,000 UTF-16 code units. Keep each listed path complete;
 * the immutable manifest remains the authority for the full artifact inventory. */
export function deliveryReworkPrompt(
  entry: Pick<WindowsDeliveryEntry, "id" | "title" | "workId" | "runId" | "manifestSha256">,
  manifest: Pick<WindowsDeliveryManifest, "run" | "acceptance" | "artifacts">,
): string {
  const header = [
    `基于已接受交付版本继续修订：${JSON.stringify(entry.title)}`,
    `来源目标：${entry.workId}`,
    `来源运行：${entry.runId} · 冻结运行 SHA256 ${manifest.run.fingerprint}`,
    `交付版本：${entry.id} · 清单 SHA256 ${entry.manifestSha256}`,
    `人工接受记录：${manifest.acceptance.id} · 接受证据 SHA256 ${manifest.acceptance.evidenceFingerprint}`,
    `产物总数：${manifest.artifacts.length}。完整路径、字节数与 SHA256 均保留在该固定版本的 manifest.json，并可从交付版本明细与精确导出中核对。`,
    "请先说明本轮需要改变的目标与验收条件，保留历史已接受成果。此来源不会自动覆盖项目文件或重新执行任务。",
  ];
  const assemble = (rows: string[]) => [...header,
    rows.length < manifest.artifacts.length
      ? `以下仅列出 ${rows.length}/${manifest.artifacts.length} 个完整产物路径；其余 ${manifest.artifacts.length - rows.length} 个产物请核对上述清单 SHA256 对应的固定 manifest.json。摘要没有移除或截断封存清单中的证据。`
      : `以下列出全部 ${manifest.artifacts.length} 个产物；完整封存清单仍以该版本的 manifest.json 为准。`,
    ...rows,
    "上述内容是历史证据引用；创建新草稿后仍需单独准备、运行和人工接受。",
  ].join("\n");
  let rows: string[] = [];
  for (const file of manifest.artifacts.slice(0, 16)) {
    const next = [...rows, `- ${JSON.stringify(file.relative)} · ${file.sha256} · ${file.bytes} bytes`];
    if (assemble(next).length > 12000) break;
    rows = next;
  }
  const prompt = assemble(rows);
  if (prompt.length > 12000) throw Error("交付返工摘要超过输入上限，请重新核对固定清单");
  return prompt;
}
