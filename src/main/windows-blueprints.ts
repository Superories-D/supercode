import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { atomicWrite } from "../core/store";
import { translate } from "../shared/locale";
import { windowsWorkItemContentSchema, windowsStagePrompt, type WindowsWorkbenchView, type WindowsWorkItem, type WindowsWorkItemView, type WindowsCriterion, type WindowsPlanStep } from "../shared/windows-workbench";
import { blueprintInputSchema, blueprintSourceSchema, blueprintPreviewSchema, blueprintStateSchema, blueprintReadSchema, blueprintInspectSchema, blueprintApplySchema, blueprintRetrySchema, blueprintDiscardSchema,
  type BlueprintInput, type BlueprintSource, type BlueprintPreview, type BlueprintState, type BlueprintIntent, type BlueprintInspection, type BlueprintRecommendation, type BlueprintResult, type BlueprintsView } from "../shared/windows-blueprints";
import type { ProjectAssessment } from "../shared/windows-project-assessment";
import { projectFilePath } from "./windows-project-files";
import { workbenchFingerprint as hash } from "./windows-workbench-store";
import { WindowsUncertainWrite, writeWindowsJson, writeWindowsBackup } from "./windows-durable-json";

type Workbench = { read: () => Promise<WindowsWorkbenchView>; item: (id: string) => Promise<WindowsWorkItemView>; create: (input: unknown) => Promise<WindowsWorkItem>; lookupCreation: (input: unknown) => Promise<WindowsWorkItem | undefined> };
export interface WindowsBlueprintsOptions { root: string; workbench: Workbench; assessment: { inspect: (projectId: string) => Promise<ProjectAssessment> }; platform?: NodeJS.Platform;
  acquireLease?: (cwd: string, ownerId: string) => Promise<() => void | Promise<void>>; changed?: () => void; now?: () => number; write?: typeof atomicWrite; }
const MAX_BYTES = 32 * 1024 * 1024;
export const blueprintSourceFingerprint = (source: BlueprintSource) => hash({ project: source.project, facts: source.facts });
const previewFingerprint = (preview: Pick<BlueprintPreview, "input" | "sourceFingerprint" | "item">) => hash({ input: preview.input, sourceFingerprint: preview.sourceFingerprint, item: preview.item });

export function blueprintRecommendations(source: BlueprintSource): BlueprintRecommendation[] {
  const readonly = source.project.defaults.sandbox === "readOnly", ready = source.facts.directoryReady && !source.project.archivedAt && source.project.migration?.phase !== "reserved", writable = ready && !readonly && source.facts.writeReady;
  const build = source.facts.scripts.some(script => /(?:build|pack|dist|release)/i.test(script.name)) || source.facts.manifests.some(file => ["Cargo.toml", "pyproject.toml"].includes(file.path));
  const tests = source.facts.scripts.some(script => /(?:test|check|lint)/i.test(script.name)), conflicts = (source.facts.git?.conflicts ?? 0) > 0;
  const recommended = !writable || !source.facts.manifests.length ? "inspect" : conflicts ? "stabilize" : build && !!source.facts.git && !source.facts.git.staged && !source.facts.git.unstaged && !source.facts.git.untracked ? "release" : "feature";
  const common = !ready ? ["项目目录不可用或项目尚未开放，先恢复项目后再生成方案。"] : readonly ? ["项目为只读权限；只能生成不写入文件的检查方案。"] : !source.facts.writeReady ? ["写入能力尚未确认；先使用只读检查或重新检查项目。"] : [];
  return [
    { kind: "feature", available: writable, recommended: recommended === "feature", reasons: [...common, "先核对现状与限制，再实现、验证并交接一个明确成果。"] },
    { kind: "stabilize", available: writable, recommended: recommended === "stabilize", reasons: [...common, conflicts ? "已观察到 Git 冲突，先明确冲突和复现边界。" : "按复现、修正、回归验证与交接组织工作。", tests ? "发现可供审阅的测试或检查脚本，计划会引用真实脚本名称。" : "未发现测试脚本，计划要求明确记录可执行的人工验证步骤。"] },
    { kind: "release", available: writable && build && !conflicts, recommended: recommended === "release", reasons: [...common, !build ? "尚未发现构建定义或构建脚本，暂不推荐发布准备。" : conflicts ? "Git 冲突尚未处理，暂不生成发布准备计划。" : "按真实构建定义准备本地产物、检查并交接，不自动发布。"] },
    { kind: "inspect", available: ready, recommended: recommended === "inspect", reasons: [...(!ready ? common : []), "只读检查清单、实现与风险，输出说明和下一步决定，不生成文件。"] },
  ];
}

export function generateBlueprintPlan(input: BlueprintInput, source: BlueprintSource) {
  const text = (value: string, args?: Record<string, unknown>) => translate(value, input.language, args);
  const scriptNames = source.facts.scripts.map(script => JSON.stringify(script.name)).join(", "), manifestNames = source.facts.manifests.map(file => `${file.path} (${file.sha256})`).join("\n");
  const common = [text("本次预期结果："), input.outcome, text("用户约束："), input.constraints.length ? input.constraints.join("\n") : text("遵守当前项目说明与明确授权范围。"), text("已观察到的项目清单："), manifestNames || text("尚未发现受支持的项目清单；先检查实际目录与说明。"),
    text("已声明脚本名称：{scripts}", { scripts: scriptNames || text("未发现") }), text("脚本名称仅作为来源线索。执行前先阅读真实脚本并确认权限，不把声明当成已通过验证。"), text("保留已有工作。发现不在范围内的变更或缺少授权时，停止该部分并说明。")].join("\n\n");
  const manual = (value: string): WindowsCriterion => ({ id: randomUUID(), kind: "manual", text: text(value), required: true });
  const files = (): WindowsCriterion[] => input.paths.map((relative, index) => ({ id: randomUUID(), kind: "delivery", text: text("交付文件存在并可读取：{path}", { path: relative }), required: true, deliveryCheck: { kind: "file", path: relative, label: text("预期产物 {index}", { index: index + 1 }), minBytes: 1 } }));
  const stages: WindowsPlanStep[] = [];
  const stage = (title: string, instruction: string, dependencies: number[], access: "readOnly" | "workspaceWrite", criteria: WindowsCriterion[] = []) => stages.push({ id: randomUUID(), title: text(title), prompt: [text(instruction), common].join("\n\n"), dependsOn: dependencies.map(index => stages[index].id), access, gate: "approval-before-start", criteria });
  const writeAccess = source.project.defaults.sandbox;
  if (input.kind === "inspect") {
    stage("读取项目事实", "只读核对项目说明、清单、脚本和 Git 状态。列出已确认事实与未能确认的部分，不修改文件。", [], "readOnly", [manual("项目事实有明确来源，未知项没有写成通过。")]);
    stage("检查实现与风险", "围绕用户预期结果检查现有实现、依赖与边界。用文件位置和具体行为支持结论，不修改文件。", [0], "readOnly", [manual("风险和建议能对应到实际代码或配置。")]);
    stage("形成检查结论", "给出清楚的检查结论、优先事项与可审阅的后续计划。说明哪些问题仍需真实程序验证；不要写入报告文件。", [1], "readOnly", [manual("检查结论回答了目标问题，并明确后续行动与限制。")]);
  } else if (input.kind === "feature") {
    stage("确认现状与接入点", "阅读实际实现，确认目标用户流程、接入点与必须保留的行为。输出可供后续实现使用的明确约定。", [], "readOnly", [manual("现状、接入点和预期行为已经明确。")]);
    stage("核对约束与验收方式", "独立核对项目约束、错误处理、权限与数据边界。为用户预期结果列出实际可检查的验收步骤。", [], "readOnly", [manual("约束与验收步骤完整，未引入额外授权。")]);
    stage("实现约定成果", "依据前置阶段的约定实现完整用户流程，处理失败和恢复路径。按下列明确路径准备产物，不修改范围外的内容。", [0, 1], writeAccess, files());
    stage("验证完整用户流程", "实际验证主要流程、边界和失败恢复。优先审阅并使用项目已有测试定义；没有自动测试时记录可重复的人工检查。修正本范围内的问题后重新核对。", [2], writeAccess, [manual("主要流程与失败恢复已实际检查，并保留结果说明。")]);
    stage("整理交接依据", "汇总实际变更、产物路径、验证结果与剩余限制。保留能够支持人工验收的依据，不将阶段完成等同于目标已接受。", [3], "readOnly", [manual("交接说明可支持用户逐项接受目标。")]);
  } else if (input.kind === "stabilize") {
    stage("定位复现与冲突", "阅读实际代码、报错线索与 Git 状态，确定可复现的问题边界。冲突存在时先记录来源和保留要求，不直接覆盖已有工作。", [], "readOnly", [manual("问题与冲突的复现条件及影响范围已明确。")]);
    stage("建立回归检查", "审阅现有测试脚本，为确定的问题建立或执行具体回归检查。缺少测试定义时记录可重复步骤，不声称未执行的测试已经通过。", [0], writeAccess, [manual("回归检查能够反映原问题，而非仅复述实现。")]);
    stage("修正问题并保留行为", "按照已确认的复现和回归检查修正问题，保留无关行为与用户已有工作。按明确路径准备需要交接的产物。", [1], writeAccess, files());
    stage("复核稳定性", "重新执行获准的回归检查，检查相邻流程与错误恢复。对仍未验证的环境或条件明确标记，不扩大修复范围。", [2], writeAccess, [manual("修复结果和相邻行为已实际核对，剩余限制清楚。")]);
    stage("交接修复结论", "记录问题原因、修改位置、真实验证步骤与结果，以及后续注意事项。保持旧运行和审阅证据可追溯。", [3], "readOnly", [manual("修复结论有实际证据，用户能决定是否接受。")]);
  } else {
    stage("确认发布输入", "核对当前项目清单、版本、Git 工作区和用户预期产物。说明已有未提交变更及其归属；不提交或切换分支。", [], "readOnly", [manual("本次本地产物的输入与范围已经明确。")]);
    stage("审阅构建与交付约定", "读取真实构建脚本及配置，核对产物位置、验证要求和权限。发现发布、上传或凭据操作时将其排除，等待另外的明确授权。", [0], "readOnly", [manual("构建与验证步骤已审阅，发布和上传没有隐含执行。")]);
    stage("构建本地产物", "按已审阅且获准的构建流程生成本地产物，保留输出与错误信息。只写入项目授权范围，不发布、上传或安装到系统。", [0, 1], writeAccess, files());
    stage("检查产物与使用流程", "检查预期产物内容与实际使用流程，执行获准的验证。记录目标平台上已执行和仍未执行的检查，不将本机构建当作跨平台验证。", [2], writeAccess, [manual("产物与使用流程已检查，环境限制有明确说明。")]);
    stage("交接发布准备结果", "提供产物位置、构建来源、验证结果和后续发布前的待办。仅交接本地准备成果，不执行外部发布。", [3], "readOnly", [manual("发布准备结果可审阅，后续发布仍由用户单独决定。")]);
  }
  if (input.paths.length) for (const step of stages.filter(step => step.access === "workspaceWrite")) step.prompt += "\n\n" + text("本次明确的预期产物路径：") + "\n" + input.paths.join("\n");
  if (stages.some(step => step.prompt.length > 48000)) throw Error("起步输入超过阶段指令上限，请精简约束或产物路径；原输入未被截断。");
  const item = windowsWorkItemContentSchema.parse({ projectId: input.projectId, title: input.title, brief: input.outcome,
    scope: [text("完成目标说明中明确的用户结果，并保留可审阅的实际依据。"), ...input.constraints],
    exclusions: [text("不自动发布、上传或处理凭据。"), text("不将未执行的检查写成通过，也不将任务完成等同于人工接受。")],
    criteria: [manual("实际结果满足目标说明与用户约束，用户已检查并明确接受。"), manual("验证结果、未验证部分和剩余限制已清楚交接。"), ...files()],
    steps: stages, contextPackIds: [], priority: "normal",
  });
  if (item.steps.some(step => windowsStagePrompt(item, source.project, step).length > 100000)) throw Error("项目说明与起步方案合计超过单阶段执行上限，请精简后重新预览；未截断任何指令。");
  return item;
}

/** A project-conditioned authoring workflow. It can create only a draft goal;
 * it has no Scheduler admission or task-start capability. */
export class WindowsBlueprints {
  private state: BlueprintState = { version: 1, revision: 0, intents: [], receipts: [] };
  private loaded?: Promise<void>; private chain: Promise<unknown> = Promise.resolve(); private uncertain?: Error; private closing = false;
  private previews = new Map<string, BlueprintPreview>();
  constructor(private options: WindowsBlueprintsOptions) {}
  private get file() { return path.join(this.options.root, "windows-blueprints.json"); }
  private now() { return (this.options.now ?? Date.now)(); }
  async load() {
    if ((this.options.platform ?? process.platform) !== "win32") throw Error("项目起步方案仅适用于 Windows 工作台");
    this.loaded ??= (async () => { try {
      const stat = await fs.lstat(this.file); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw Error("size"); const state = blueprintStateSchema.parse(JSON.parse(await fs.readFile(this.file, "utf8")));
      if (new Set(state.intents.map(value => value.id)).size !== state.intents.length || new Set(state.intents.map(value => value.command.requestId)).size !== state.intents.length || new Set(state.receipts.map(value => value.requestId)).size !== state.receipts.length) throw Error("identity");
      for (const intent of state.intents) {
        const preview = intent.preview;
        if (intent.id !== preview.id || preview.input.projectId !== preview.source.project.id || preview.item.projectId !== preview.source.project.id || blueprintSourceFingerprint(preview.source) !== preview.sourceFingerprint || previewFingerprint(preview) !== preview.fingerprint || hash(intent.command.item) !== hash(preview.item) || !state.receipts.some(receipt => receipt.kind === "apply" && receipt.requestId === intent.requestId && receipt.intentId === intent.id)) throw Error("source");
        if ((intent.state === "created") !== !!intent.itemId || (intent.state === "discarded") !== !!intent.discardNote || intent.state === "discarded" && intent.discardedAt === undefined || intent.preview.item.steps.some(step => step.gate !== "approval-before-start" || intent.preview.input.kind === "inspect" && step.access !== "readOnly" || intent.preview.source.project.defaults.sandbox === "readOnly" && step.access !== "readOnly")) throw Error("permission");
      }
      if (state.receipts.some(receipt => !state.intents.some(intent => intent.id === receipt.intentId))) throw Error("receipt"); this.state = state;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("项目起步记录无法校验，原文件已保留；不会重新创建目标。"); } })(); return this.loaded;
  }
  private queue<T>(action: () => Promise<T>) { const result = this.chain.catch(() => {}).then(async () => { await this.load(); if (this.closing) throw Error("工作台正在退出，请稍后恢复原起步操作。"); if (this.uncertain) throw this.uncertain; return action(); }); this.chain = result; return result; }
  private view(projectId?: string): BlueprintsView { return { ...structuredClone(this.state), intents: structuredClone(this.state.intents.filter(intent => !projectId || intent.preview.input.projectId === projectId)), ...(this.uncertain ? { issue: this.uncertain.message } : {}) }; }
  async read(value: unknown = {}) { const input = blueprintReadSchema.parse(value); await this.chain.catch(() => {}); await this.load(); return this.view(input.projectId); }
  private async commit(next: BlueprintState) {
    const state = blueprintStateSchema.parse(next), raw = JSON.stringify(state); if (Buffer.byteLength(raw) > MAX_BYTES) throw Error("项目起步记录已达到容量上限，请保留历史并检查存储空间。");
    if (this.state.revision) await writeWindowsBackup(this.file + ".previous", JSON.stringify(this.state), this.options.write);
    try { await writeWindowsJson(this.file, raw, this.state.revision ? JSON.stringify(this.state) : undefined, this.options.write); } catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; }
    this.state = state; try { this.options.changed?.(); } catch { /* UI observers cannot undo a committed intent. */ }
  }
  private expect(revision: number) { if (revision !== this.state.revision) throw Error("项目起步记录已变化，请刷新后重新确认。"); }
  private known(kind: "apply" | "discard", input: { requestId: string }) { const receipt = this.state.receipts.find(value => value.requestId === input.requestId); if (!receipt) return; if (receipt.kind !== kind || receipt.fingerprint !== hash(input)) throw Error("起步操作请求编号已用于其他内容"); return this.intent(receipt.intentId); }
  private intent(id: string) { const intent = this.state.intents.find(value => value.id === id); if (!intent) throw Error("项目起步操作不存在"); return intent; }
  private result(intent: BlueprintIntent): BlueprintResult { return { intentId: intent.id, itemId: intent.itemId, view: this.view(intent.preview.input.projectId) }; }
  private async observe(projectId: string): Promise<{ inspection: BlueprintInspection; revision: number }> {
    const workspace = await this.options.workbench.read(); if (workspace.issue) throw Error(workspace.issue); const project = workspace.projects.find(value => value.id === projectId); if (!project || project.archivedAt || project.migration?.phase === "reserved") throw Error("项目尚未开放，请先恢复项目后再创建起步方案。");
    const assessment = await this.options.assessment.inspect(project.id), fresh = await this.options.workbench.read(), current = fresh.projects.find(value => value.id === project.id);
    if (fresh.issue) throw Error(fresh.issue); if (!current || hash(current) !== hash(project) || assessment.projectId !== project.id || assessment.projectRevision !== project.revision) throw Error("检查期间项目配置已变化，请重新检查起步条件。");
    const source = blueprintSourceSchema.parse({ project, facts: { directory: assessment.directory, directoryReady: assessment.checks.find(value => value.id === "directory")?.status === "passed", writeReady: assessment.checks.find(value => value.id === "write")?.status === "passed",
      manifests: [...assessment.manifests].sort((a, b) => a.path.localeCompare(b.path)), scripts: [...assessment.scripts].sort((a, b) => a.name.localeCompare(b.name)), git: assessment.git },
      observed: { checkedAt: assessment.checkedAt, cliReady: assessment.checks.find(value => value.id === "cli")?.status === "passed", enabledAccounts: assessment.accountObservation.enabled, eligibleAccounts: assessment.accountObservation.eligible } });
    if (new Set(source.facts.manifests.map(value => value.path.toLocaleLowerCase())).size !== source.facts.manifests.length || new Set(source.facts.scripts.map(value => value.name)).size !== source.facts.scripts.length) throw Error("项目清单或脚本身份重复，无法生成可靠起步方案。");
    return { inspection: { project, assessment, source, sourceFingerprint: blueprintSourceFingerprint(source), recommendations: blueprintRecommendations(source) }, revision: fresh.revision };
  }
  inspect(value: unknown) { const input = blueprintInspectSchema.parse(value); return this.queue(async () => (await this.observe(input.projectId)).inspection); }
  preview(value: unknown): Promise<BlueprintPreview> { const input = blueprintInputSchema.parse(value); return this.queue(async () => {
    input.paths = input.paths.map(projectFilePath); if (new Set(input.paths.map(value => value.toLocaleLowerCase())).size !== input.paths.length) throw Error("起步方案的产物路径在 Windows 上重复");
    if (input.kind === "inspect" && input.paths.length) throw Error("只读检查方案不生成文件，请清空预期产物路径。"); if (input.kind !== "inspect" && !input.paths.length) throw Error("请明确至少一个项目内产物路径，再预览实施方案。");
    const { inspection } = await this.observe(input.projectId); if (!inspection.recommendations.find(value => value.kind === input.kind)?.available) throw Error("所选起步方案与当前项目条件不兼容，请检查推荐说明。");
    const item = generateBlueprintPlan(input, inspection.source), now = this.now();
    const preview = blueprintPreviewSchema.parse({ id: randomUUID(), createdAt: now, expiresAt: now + 10 * 60_000, input, source: inspection.source, sourceFingerprint: inspection.sourceFingerprint, item, fingerprint: previewFingerprint({ input, sourceFingerprint: inspection.sourceFingerprint, item }),
      notes: ["确认只创建一个工作目标草稿；不会准备任务、开始运行或批准阶段。", "产物检查核对文件存在和字节，实际内容与目标结果仍需人工接受。", ...(!inspection.source.observed.cliReady || !inspection.source.observed.eligibleAccounts ? ["运行时或账户仍需检查；草稿可以先保存，真正执行时由调度器重新核对。"] : [])] });
    this.previews.set(preview.id, preview); while (this.previews.size > 12) this.previews.delete(this.previews.keys().next().value!); return structuredClone(preview);
  }); }
  apply(value: unknown): Promise<BlueprintResult> { const input = blueprintApplySchema.parse(value); return this.queue(async () => {
    const known = this.known("apply", input); if (known) return this.result(known); this.expect(input.expectedRevision);
    if (this.state.intents.some(intent => intent.id === input.previewId)) throw Error("这份起步方案已提交，请从原操作核对结果。");
    const preview = this.previews.get(input.previewId); if (!preview || preview.expiresAt < this.now()) throw Error("项目起步预览已过期，请重新检查并预览。");
    const observed = await this.observe(preview.input.projectId); if (observed.inspection.sourceFingerprint !== preview.sourceFingerprint) throw Error("项目清单、脚本、Git 状态或配置已变化，请重新预览起步方案。");
    const intent: BlueprintIntent = { id: preview.id, requestId: input.requestId, preview: structuredClone(preview), command: { requestId: randomUUID(), expectedRevision: observed.revision, item: structuredClone(preview.item) }, createdAt: this.now(), updatedAt: this.now(), state: "pending" };
    const next = structuredClone(this.state); next.intents.push(intent); next.receipts.push({ requestId: input.requestId, kind: "apply", fingerprint: hash(input), intentId: intent.id }); next.revision++; await this.commit(next); this.previews.delete(preview.id); return this.finish(intent.id);
  }); }
  private async markCreated(id: string, item: WindowsWorkItem) { const next = structuredClone(this.state), intent = next.intents.find(value => value.id === id)!; if (item.projectId !== intent.preview.input.projectId) throw Error("起步创建回执与原项目不一致，请保留原操作。"); intent.state = "created"; intent.itemId = item.id; intent.updatedAt = this.now(); delete intent.issue; next.revision++; await this.commit(next); return this.result(intent); }
  private async attention(id: string, error: unknown) { const next = structuredClone(this.state), intent = next.intents.find(value => value.id === id)!; intent.state = "attention"; intent.updatedAt = this.now(); intent.issue = (error instanceof Error ? error.message : String(error)).slice(0, 2000); next.revision++; await this.commit(next); }
  private async finish(id: string): Promise<BlueprintResult> {
    const intent = this.intent(id); if (intent.state === "created" || intent.state === "discarded") return this.result(intent);
    let release: undefined | (() => void | Promise<void>);
    try {
      // A recorded creation takes priority over stale source, permissions and
      // revisions. An unavailable receipt store is never evidence of absence.
      const known = await this.options.workbench.lookupCreation(intent.command); if (known) return await this.markCreated(id, known);
      release = await this.options.acquireLease?.(intent.preview.source.project.cwd, `blueprint-${randomUUID()}`);
      const current = await this.observe(intent.preview.input.projectId);
      if (current.inspection.sourceFingerprint !== intent.preview.sourceFingerprint) throw Error("原起步来源已变化且尚未创建目标，请重新预览或明确放弃原操作。");
      if (current.revision !== intent.command.expectedRevision) throw Error("工作域版本已变化且原创建未确认，请保留原请求并重新核对；需要时放弃后重新预览。");
      let item: WindowsWorkItem;
      try { item = await this.options.workbench.create(intent.command); }
      catch (error) { const known = await this.options.workbench.lookupCreation(intent.command); if (!known) throw error; item = known; }
      return await this.markCreated(id, item);
    } catch (error) { if (!this.uncertain) await this.attention(id, error); throw error; }
    finally { await release?.(); }
  }
  retry(value: unknown) { const input = blueprintRetrySchema.parse(value); return this.queue(async () => { const intent = this.intent(input.intentId); if (intent.state === "created" || intent.state === "discarded") return this.result(intent); this.expect(input.expectedRevision); return this.finish(intent.id); }); }
  discard(value: unknown): Promise<BlueprintResult> { const input = blueprintDiscardSchema.parse(value); return this.queue(async () => {
    const replay = this.known("discard", input); if (replay) return this.result(replay); this.expect(input.expectedRevision); const intent = this.intent(input.intentId);
    const created = intent.itemId ? undefined : intent.state !== "discarded" ? await this.options.workbench.lookupCreation(intent.command) : undefined;
    const next = structuredClone(this.state), target = next.intents.find(value => value.id === intent.id)!;
    if (created) { if (created.projectId !== target.preview.input.projectId) throw Error("起步创建回执与原项目不一致，请保留原操作。"); target.state = "created"; target.itemId = created.id; }
    else if (!target.itemId && target.state !== "discarded") { target.state = "discarded"; target.discardedAt = this.now(); target.discardNote = input.note; }
    target.updatedAt = this.now(); delete target.issue; next.receipts.push({ requestId: input.requestId, kind: "discard", fingerprint: hash(input), intentId: intent.id }); next.revision++; await this.commit(next); return this.result(target);
  }); }
  async drain() { await this.chain.catch(() => {}); }
  async shutdown() { this.closing = true; await this.drain(); }
}
