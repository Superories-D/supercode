import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { atomicWrite } from "../core/store";
import type { Job } from "../shared/types";
import type { WindowsWorkItemView, WindowsWorkRun } from "../shared/windows-workbench";
import { runComparisonsStateSchema, runComparisonInputSchema, runConclusionInputSchema, type RunComparison, type RunComparisonsState, type WorkReworkIntent } from "../shared/windows-run-comparisons";
import { workbenchFingerprint as hash } from "./windows-workbench-store";
import { WindowsUncertainWrite, writeWindowsJson, writeWindowsBackup } from "./windows-durable-json";
import { comparisonReviewReferenceSchema } from "../shared/windows-work-actions";
const id = z.string().uuid(), string = (value: unknown) => value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2);
export class WindowsRunComparisons {
  private state: RunComparisonsState = { version: 1, revision: 0, conclusions: [], receipts: [] }; private loaded?: Promise<void>; private chain: Promise<unknown> = Promise.resolve(); private uncertain?: Error; private previews = new Map<string, RunComparison>(); private raw?: string;
  constructor(private options: { root: string; item: (id: string) => Promise<WindowsWorkItemView>; jobs: () => Job[]; now?: () => number; write?: typeof atomicWrite }) {}
  private now() { return (this.options.now ?? Date.now)(); } private get file() { return path.join(this.options.root, "windows-run-comparisons.json"); }
  private comparisonHash(comparison: RunComparison) { const { id: _id, checkedAt: _time, fingerprint: _fingerprint, ...body } = comparison; return hash(body); }
  private async disk() {
    try { const info = await fs.lstat(this.file); if (!info.isFile() || info.isSymbolicLink() || info.size > 48 * 1024 * 1024) throw Error("运行比较记录无法校验，原文件已保留。"); return await fs.readFile(this.file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  }
  private load() {
    this.loaded ??= (async () => {
      try {
        this.raw = await this.disk(); if (this.raw === undefined) return;
        const state = runComparisonsStateSchema.parse(JSON.parse(this.raw));
        if (new Set(state.conclusions.map(value => value.id)).size !== state.conclusions.length || new Set(state.receipts.map(value => value.requestId)).size !== state.receipts.length || state.receipts.some(receipt => !state.conclusions.some(value => value.id === receipt.resultId && value.requestId === receipt.requestId))) throw Error("identity");
        for (const conclusion of state.conclusions) if (this.comparisonHash(conclusion.comparison) !== conclusion.comparison.fingerprint || conclusion.itemId !== conclusion.comparison.itemId || !state.receipts.some(receipt => receipt.resultId === conclusion.id && receipt.requestId === conclusion.requestId)) throw Error("evidence");
        this.state = state;
      } catch { throw Error("运行比较记录无法校验，原文件已保留。"); }
    })(); return this.loaded;
  }
  private queue<T>(action: () => Promise<T>) { const pending = this.chain.catch(() => {}).then(async () => { await this.load(); if (this.uncertain) throw this.uncertain; return action(); }); this.chain = pending; return pending; }
  private async commit(next: RunComparisonsState) {
    const parsed = runComparisonsStateSchema.parse(next), raw = JSON.stringify(parsed); if (Buffer.byteLength(raw) > 48 * 1024 * 1024) throw Error("运行比较记录已达到容量上限，请导出历史并检查保留空间。");
    if (await this.disk() !== this.raw) { this.uncertain = Error("运行比较记录被其他写入改变，请重新启动后读取原记录"); throw this.uncertain; }
    if (this.raw !== undefined) await writeWindowsBackup(this.file + ".previous", this.raw, this.options.write);
    try { await writeWindowsJson(this.file, raw, this.raw, this.options.write); }
    catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; }
    this.state = parsed; this.raw = raw;
  }
  async read(value: unknown) {
    const input = z.object({ itemId: id }).strict().parse(value); await this.chain.catch(() => {}); await this.load();
    const conclusions = this.state.conclusions.filter(value => value.itemId === input.itemId);
    return { ...structuredClone(this.state), conclusions: structuredClone(conclusions), receipts: structuredClone(this.state.receipts.filter(receipt => conclusions.some(value => value.id === receipt.resultId))), ...(this.uncertain ? { issue: this.uncertain.message } : {}) };
  }
  private collect(view: WindowsWorkItemView, run: WindowsWorkRun, jobs: Job[]) {
    const runView = view.runs.find(value => value.runId === run.id); if (!runView) throw Error("运行的权威状态尚无法读取");
    const recorded = run.frozen.item.steps.map(step => { const jobId = run.jobs.find(value => value.stepId === step.id)?.jobId, job = jobs.find(value => value.id === jobId), duration = job?.completion && job.completion.finishedAt >= job.completion.startedAt ? job.completion.finishedAt - job.completion.startedAt : undefined;
      return { stepId: step.id, jobId, title: step.title, state: job?.state ?? "missing", tokenTotal: job?.tokenUsage?.totalTokens, durationMs: duration, issue: job?.lastError?.slice(0, 4000), delivery: job?.delivery?.reports.at(-1)?.status };
    });
    const side: RunComparison["left"] = { runId: run.id, createdAt: run.createdAt, title: run.frozen.item.title, state: runView.state, fingerprint: run.fingerprint, evidenceFingerprint: runView.evidenceFingerprint, projectRevision: run.projectRevision, workItemRevision: run.workItemRevision, stepIds: run.frozen.item.steps.map(step => step.id), contextFingerprint: run.frozen.context.fingerprint, jobs: recorded, reportedTokens: recorded.reduce((sum, job) => sum + (job.tokenTotal ?? 0), 0), jobsWithoutUsage: recorded.filter(job => job.tokenTotal === undefined).length, completedStageMs: recorded.reduce((sum, job) => sum + (job.durationMs ?? 0), 0), jobsWithoutDuration: recorded.filter(job => job.durationMs === undefined).length };
    return { side, reviews: view.item.reviews.filter(review => review.runId === run.id), runView, jobs: recorded.map(job => { const source = jobs.find(value => value.id === job.jobId); return { ...job, completion: source?.completion, recovery: source?.recoveryRequired, delivery: source?.delivery }; }) };
  }
  private async compare(input: z.infer<typeof runComparisonInputSchema>): Promise<RunComparison> {
    const view = await this.options.item(input.itemId), left = view.item.runs.find(run => run.id === input.leftRunId), right = view.item.runs.find(run => run.id === input.rightRunId); if (!left || !right) throw Error("请选择同一目标中两个确实存在的运行"); const jobs = structuredClone(this.options.jobs()), a = this.collect(view, left, jobs), b = this.collect(view, right, jobs), rows: RunComparison["rows"] = [];
    const add = (key: string, label: string, kind: RunComparison["rows"][number]["kind"], before: unknown, after: unknown, stepId?: string) => { const beforeText = string(before), afterText = string(after), beforeHash = hash(beforeText), afterHash = hash(afterText); rows.push({ key, label, kind, stepId, state: beforeHash === afterHash ? "same" : before === undefined ? "added" : after === undefined ? "removed" : "changed", before: beforeText.slice(0, 64000), after: afterText.slice(0, 64000), beforeHash, afterHash, shortened: beforeText.length > 64000 || afterText.length > 64000 }); };
    for (const field of ["title", "brief", "scope", "exclusions"] as const) add(`goal/${field}`, { title: "目标名称", brief: "目标说明", scope: "工作范围", exclusions: "明确排除" }[field], "goal", left.frozen.item[field], right.frozen.item[field]);
    for (const field of ["cwd", "instructions", "defaults"] as const) add(`project/${field}`, { cwd: "执行目录", instructions: "项目工作约定", defaults: "项目执行权限与设置" }[field], "project", left.frozen.project[field], right.frozen.project[field]);
    add("context", "固定上下文与资料来源", "context", { ids: left.frozen.context.ids, fingerprint: left.frozen.context.fingerprint }, { ids: right.frozen.context.ids, fingerprint: right.frozen.context.fingerprint });
    const matching = <T extends { id: string }>(a: T[], b: T[], emit: (id: string, before?: T, after?: T) => void) => { for (const id of new Set([...a.map(value => value.id), ...b.map(value => value.id)])) emit(id, a.find(value => value.id === id), b.find(value => value.id === id)); };
    matching(left.frozen.item.criteria, right.frozen.item.criteria, (id, before, after) => add(`criterion/${id}`, (after ?? before)!.text, "criterion", before, after));
    add("stage-order", "阶段顺序", "stage", left.frozen.item.steps.map(step => step.id), right.frozen.item.steps.map(step => step.id));
    matching(left.frozen.item.steps, right.frozen.item.steps, (id, before, after) => {
      const definition = (step: typeof before, run: WindowsWorkRun) => { if (!step) return undefined; const index = run.frozen.item.steps.findIndex(value => value.id === step.id), input = run.frozen.inputs[index]; return { ...step, model: input?.model, effort: input?.effort, bucket: input?.bucket, sandbox: input?.sandbox, approvalPolicy: input?.approvalPolicy, renderedPromptSha256: hash(input?.prompt ?? "") }; };
      add(`stage/${id}`, (after ?? before)!.title, "stage", definition(before, left), definition(after, right), id);
    });
    add("recorded-evidence", "记录的运行结果与验收证据", "evidence", { state: a.runView.state, evidence: a.runView.evidenceFingerprint, jobs: a.jobs, reviews: a.reviews }, { state: b.runView.state, evidence: b.runView.evidenceFingerprint, jobs: b.jobs, reviews: b.reviews });
    const comparison: RunComparison = { id: randomUUID(), itemId: view.item.id, projectId: view.project.id, checkedAt: this.now(), fingerprint: "", sourceFingerprint: hash({ left, right, a, b }), left: a.side, right: b.side, rows }; comparison.fingerprint = this.comparisonHash(comparison);
    if (Buffer.byteLength(JSON.stringify(comparison)) > 4 * 1024 * 1024) throw Error("本次运行比较内容过大，请使用各运行的证据明细逐项核对。"); return comparison;
  }
  async preview(value: unknown) { const input = runComparisonInputSchema.parse(value); await this.chain.catch(() => {}); await this.load(); const comparison = await this.compare(input); this.previews.set(comparison.id, comparison); while (this.previews.size > 10) this.previews.delete(this.previews.keys().next().value!); return comparison; }
  conclude(value: unknown) { const input = runConclusionInputSchema.parse(value); return this.queue(async () => {
    const receipt = this.state.receipts.find(value => value.requestId === input.requestId); if (receipt) { if (receipt.fingerprint !== hash(input)) throw Error("运行比较请求编号已用于其他内容"); return structuredClone(this.state.conclusions.find(value => value.id === receipt.resultId)); }
    if (input.expectedRevision !== this.state.revision) throw Error("运行比较记录已变化，请刷新后重新确认。"); const comparison = this.previews.get(input.comparisonId); if (!comparison || this.now() - comparison.checkedAt > 10 * 60_000) throw Error("运行比较已过期，请重新比较。"); const fresh = await this.compare({ itemId: comparison.itemId, leftRunId: comparison.left.runId, rightRunId: comparison.right.runId }); if (fresh.fingerprint !== comparison.fingerprint) throw Error("运行结果或审阅证据已变化，请重新比较后保存结论。");
    const next = structuredClone(this.state), conclusion = { id: randomUUID(), requestId: input.requestId, itemId: comparison.itemId, createdAt: this.now(), decision: input.decision, note: input.note, comparison }; next.conclusions.push(conclusion); next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), resultId: conclusion.id }); next.revision++; await this.commit(next); return structuredClone(conclusion);
  }); }
  async rework(value: unknown): Promise<WorkReworkIntent> {
    const input = z.object({ id }).strict().parse(value); await this.chain.catch(() => {}); await this.load(); if (this.uncertain) throw this.uncertain;
    const record = this.state.conclusions.find(value => value.id === input.id); if (!record) throw Error("运行比较结论不存在");
    if (record.decision !== "rework") throw Error("请先明确保存要求返工的比较结论");
    const comparison = record.comparison, view = await this.options.item(record.itemId), run = view.item.runs.find(run => run.id === comparison.right.runId);
    if (!run || view.issue || view.item.id !== record.itemId || view.item.projectId !== comparison.projectId || view.project.id !== comparison.projectId || view.item.archivedAt || view.project.archivedAt || run.fingerprint !== comparison.right.fingerprint) throw Error("比较中的返工来源已无法核对");
    const changed = comparison.rows.filter(row => row.kind === "stage" && row.stepId && row.state !== "same" && row.state !== "removed").map(row => row.stepId!);
    return { requestId: randomUUID(), workId: record.itemId, runId: run.id, stepIds: changed.length ? changed : comparison.right.stepIds,
      comparisonReview: { conclusionId: record.id, comparisonFingerprint: comparison.fingerprint },
      reason: `Historical run comparison ${record.id}\nComparison SHA256: ${comparison.fingerprint}\nLeft: ${comparison.left.runId}\nRight: ${comparison.right.runId}\nUser conclusion: ${record.note}\nReview the selected stages against the frozen requirements before preparing rework. This reference does not grant permission to start execution.` };
  }
  async resolveRework(value: unknown, source: { workId: string; runId: string }) {
    const reference = comparisonReviewReferenceSchema.parse(value), intent = await this.rework({ id: reference.conclusionId });
    if (intent.workId !== source.workId || intent.runId !== source.runId || hash(intent.comparisonReview) !== hash(reference)) throw Error("比较返工来源不属于所选目标运行或固定结论");
    return intent.reason;
  }
  async export(value: unknown) { const input = z.object({ id }).strict().parse(value); await this.chain.catch(() => {}); await this.load(); const conclusion = this.state.conclusions.find(value => value.id === input.id); if (!conclusion) throw Error("运行比较结论不存在"); const content = JSON.stringify({ format: "codex-relay-run-comparison", version: 1, conclusion }, null, 2) + "\n"; return { fileName: `run-comparison-${conclusion.id}.json`, content, sha256: createHash("sha256").update(content).digest("hex") }; }
  async drain() { await this.chain.catch(() => {}); }
}
