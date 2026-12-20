import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { GeminiRpc } from "./gemini-rpc";
import { initializeAntigravity, sharedSignInRequired } from "./gemini-api";
import type { Outcome, Worker, WorkerAuth, WorkerContext } from "./worker";
import { completionOutcome, taskPrompt } from "./completion";
import { errorKind } from "./quota";
import { ProcessSafetyError } from "./process-safety-error";
import { redact } from "./redact";
import {prepareAntigravityProfile,clearAntigravityCredentials} from "./antigravity-profile";
import type { ThreadGoal } from "../shared/types";
import { goalBudgetState } from "../shared/goal";
import { formatProviderHandoffPrompt } from "./provider-handoff";
import {
  GEMINI_GOAL_MAX_CONTINUATION_STEPS,
  applyGeminiGoalCommand,
  buildGeminiGoalPrompt,
  extractGeminiUsageTokens,
  inspectGeminiGoalResponse,
  shouldPauseGeminiGoalOnBudget,
} from "./gemini-goal";

type QueuedTurn = { prompt: any[]; resolve(value: unknown): void; reject(error: Error): void };
type PendingSteer = { settled: Promise<void>; cancel(error: Error): void };

export function classifyGeminiError(error: unknown): Outcome["kind"] | "auth" {
  const raw: any = error && typeof error === "object" ? error : {};
  if (["quota","auth","modelUnavailable","recoverable"].includes(raw.kind)) return raw.kind;
  const detail = raw.detail ?? raw;
  const serialized = `${raw.message??""} ${JSON.stringify(detail)}`.toLowerCase();
  const values: any[] = [raw, detail, detail.error, detail.data, detail.data?.error];
  const status = values.map(value => Number(value?.status ?? value?.statusCode ?? value?.httpStatus ?? value?.response?.status)).find(value => Number.isFinite(value) && value > 0);
  const codes = values.map(value => String(value?.code ?? value?.status ?? "").toLowerCase()).join(" ");
  if (status === 429 || /resource_exhausted|quota_exceeded|rate.?limit/.test(codes + " " + serialized)) return "quota";
  if (status === 401 || /unauthenticated|invalid_grant|auth_required|authentication required|invalid authentication credentials/.test(codes + " " + serialized)) return "auth";
  if (/model_not_found|modelnotfound|model_access_denied|permission_not_allowed|\bmodel\b.{0,80}\b(?:not found|not available|not supported|access denied)\b/.test(codes + " " + serialized)) return "modelUnavailable";
  // Antigravity's active stream can transiently return 404 NOT_FOUND for a
  // previously validated model route; only explicit model-specific errors
  // above should become account/model denials.
  if (status === 404 || /\bnot_found\b|requested entity was not found/.test(codes + " " + serialized)) return "recoverable";
  if (status && status >= 500 || /unavailable|deadline_exceeded|internal_error|backend_error/.test(codes + " " + serialized)) return "recoverable";
  const common = errorKind(error);
  if (common === "auth" || common === "quota") return common;
  return common === "transient" ? "recoverable" : "error";
}

/**
 * Antigravity 1.5.x may encode a failed model step as a warning assistant
 * message and still answer session/prompt with end_turn. Only inspect lines
 * carrying the CLI's explicit warning/error framing; ordinary assistant text
 * (including discussion of quotas, auth, models, or HTTP statuses) is content.
 */
function classifyAntigravityDiagnostic(text: string): { kind: Outcome["kind"] | "auth"; message: string } | undefined {
  // This terminal banner has no backend code. Require the entire native
  // message, allowing blank lines but excluding quoted/code/prose examples.
  // API error (attempt N) warnings can precede a successful native retry.
  const network = /^(?:[ \t]*\r?\n)*⚠(?:\uFE0F)?[ \t]+(There was a network issue connecting to the server, please try again\.)(?:\r?\n[ \t]*)*$/.exec(text);
  if (network) return { kind: "recoverable", message: network[1] };
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    const match = /^⚠(?:️)?\s*(?:Agent execution terminated due to error\.?|(?:HTTP\s+)?Error\s+\d{3}\b.*|(?:HTTP\s+)?\d{3}\s+\w.*|(?:RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|UNAUTHENTICATED|INVALID_GRANT|MODEL_NOT_FOUND|MODEL_ACCESS_DENIED|UNAVAILABLE|DEADLINE_EXCEEDED|INTERNAL)\b.*|Authentication required\b.*|Invalid authentication credentials\b.*|.*(?:quotaResetTimeStamp|quotaResetTime|quota reset time)\s*[:=].*)$/i.exec(line);
    if (!match) continue;
    // The generic native banner is diagnostic only if it stands alone or is
    // followed by native error detail lines. Do not classify arbitrary prose
    // that merely contains the same words.
    const detailLines = [line];
    if (/^⚠(?:️)?\s*Agent execution terminated due to error\.?$/i.test(line)) {
      for (let next = index + 1; next < lines.length && next <= index + 3; next++) {
        const detail = lines[next].trim();
        if (!detail) continue;
        if (!/^(?:HTTP\s+)?(?:Error\s+)?\d{3}\b|^(?:NOT_FOUND|RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|UNAUTHENTICATED|INVALID_GRANT|MODEL_NOT_FOUND|MODEL_ACCESS_DENIED|UNAVAILABLE|DEADLINE_EXCEEDED|INTERNAL)\b|^(?:Message|Status|Details|reason|quotaResetTimeStamp)\s*:/i.test(detail)) break;
        detailLines.push(detail);
      }
    }
    const diagnostic = detailLines.join(" ").replace(/^⚠(?:️)?\s*/, "");
    let kind: Outcome["kind"] | "auth";
    if (/\b(?:RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|quota(?:\s+(?:reached|exhausted|exceeded))?|rate.?limit)\b|\b(?:HTTP\s+|Error\s+)429\b/i.test(diagnostic)) kind = "quota";
    else if (/\b(?:UNAUTHENTICATED|INVALID_GRANT)\b|\b(?:HTTP\s+|Error\s+)401\b|authentication required|invalid authentication credentials/i.test(diagnostic)) kind = "auth";
    else if (/\b(?:MODEL_NOT_FOUND|MODEL_ACCESS_DENIED)\b|\bmodel\b.{0,80}\b(?:not found|not available|not supported|access denied)\b/i.test(diagnostic)) kind = "modelUnavailable";
    else if (/\b(?:UNAVAILABLE|DEADLINE_EXCEEDED|INTERNAL|BAD_GATEWAY)\b|\b(?:HTTP\s+|Error\s+)5\d\d\b|\b(?:HTTP\s+|Error\s+)404\b/i.test(diagnostic)) kind = "recoverable";
    else kind = "recoverable"; // The native generic failure banner has no surviving backend code.
    return { kind, message: diagnostic };
  }
  return undefined;
}

export function geminiErrorOutcome(error: unknown, model?: string): Outcome {
  const kind = classifyGeminiError(error);
  const marked=kind==="auth" ? Object.assign(new Error((error as any)?.message || "Antigravity authentication failed",{cause:error}),{kind:"auth"}) : error;
  return { kind: kind === "auth" ? "recoverable" : kind, error:marked, model };
}

export class GeminiWorker extends EventEmitter implements Worker {
  private rpc?: GeminiRpc;
  private sessionId?: string;
  private requests = new Map<string, number | string>();
  private requestOptions = new Map<string, any[]>();
  private active = false;
  private stopped = false;
  private closing = false;
  private promptTask?: Promise<void>;
  private currentMessageId?: string;
  private currentTurnId?: string;
  private toolLabels = new Map<string, { title?: string; kind?: string }>();
  private acceptance?: Promise<void>;
  private messageStarted = false;
  private text = "";
  private model?: string;
  private nativeModel?: string;
  private sessionModels: any;
  private selectedConfig?:{modelId:string;modelValue:string;effortId?:string;effort?:string};
  private nativeTurnError?: unknown;
  private instructionsInstalled=false;
  private ownsProfile=false;
  private heartbeat?: NodeJS.Timeout;
  private queuedTurns: QueuedTurn[] = [];
  private pendingSteers = new Set<PendingSteer>();
  private activeQueuedTurns = new Set<QueuedTurn>();
  private goal?: ThreadGoal | null;
  private goalContinuationSteps = 0;
  private goalUsageTrackedInTurn = false;
  private turnReportedUsageTokens = 0;
  private settle!: (o: Outcome) => void;
  private settled = false;
  done = new Promise<Outcome>(resolve => this.settle = resolve);
  constructor(private ctx: WorkerContext) {
    super();
    this.goal = ctx.job.goal ? structuredClone(ctx.job.goal) : null;
  }

  async start(auth: WorkerAuth) {
    try {
      if (auth.provider !== "gemini" || auth.gemini?.authSource !== "cockpit") throw sharedSignInRequired();
      await fs.mkdir(this.ctx.home,{recursive:true,mode:0o700});
      await GeminiRpc.assertHomeIdle(this.ctx.home);
      this.ownsProfile=true;
      const cliArgs=await prepareAntigravityProfile(this.ctx.home,this.ctx.job,this.ctx.config?.["mcp_servers.relay_subagents"] as {url:string;headers?:Record<string,string>}|undefined);
      this.rpc = await GeminiRpc.open(this.ctx.geminiCli ?? this.ctx.cli,this.ctx.home,cliArgs);
      this.rpc.on("request", message => void this.request(message).catch(error=>this.finish({kind:"error",error})));
      this.rpc.on("session/update", update => this.update(update));
      this.rpc.on("disconnected", error => { if (!this.closing) this.finish({ kind: "recoverable", error }); });
      this.rpc.on("diagnostic", value => this.emit("log", redact(String(value).slice(0, 4000))));
      const initialized = await initializeAntigravity(this.rpc);

      const cwd = this.ctx.job.cwd || process.cwd();
      const servers = this.mcpServers();
      const existing = this.ctx.job.threadId;
      const append=initialized?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append;
      const meta=!existing && append && this.ctx.instructions ? {_meta:{antigravity:{systemPrompt:{append:this.ctx.instructions}}}} : {};
      const result = existing
        ? await this.rpc.call("session/load", { sessionId: existing, cwd, mcpServers: servers })
        : await this.rpc.call("session/new", { cwd, mcpServers: servers,...meta });
      this.instructionsInstalled=Object.keys(meta).length>0;
      this.sessionId = existing || result?.sessionId;
      if (typeof this.sessionId !== "string" || !this.sessionId) throw Error("Gemini ACP did not return a sessionId");
      this.ctx.job.threadId = this.sessionId;
      this.goal = this.ctx.job.goal ? structuredClone(this.ctx.job.goal) : null;
      if (this.goal && this.goal.threadId !== this.sessionId) {
        this.goal.threadId = this.sessionId;
        this.syncGoal();
      }
      this.sessionModels=result;
      await this.ctx.checkpoint(this.sessionId, undefined, false);
      if (this.ctx.job.planMode) {
        const mode=this.configOption("mode");
        if (mode && this.configValues(mode).includes("plan")) await this.setConfigOption(mode.id,"plan");
        else {
          const planMode = result?.modes?.availableModes?.find((mode: any) => mode.id === "plan" || mode.name?.toLowerCase() === "plan");
          if (!planMode) throw Object.assign(Error("Gemini ACP did not advertise its safe plan mode"), { kind: "error" });
          await this.rpc.call("session/set_mode", { sessionId: this.sessionId, modeId: planMode.id });
        }
      } else if (this.ctx.job.sandbox === "readOnly") {
        const mode = this.configOption("mode");
        if (mode?.currentValue === "plan") {
          const values = this.configValues(mode);
          const target = values.includes("accept-edits") ? "accept-edits" : values.includes("default") ? "default" : undefined;
          if (!target) throw Object.assign(Error("Gemini ACP cannot leave a restored plan mode for this read-only job"), { kind: "recoverable" });
          await this.setConfigOption(mode.id, target);
        }
      }
      if (!this.ctx.shouldStart()) { this.finish({ kind: "interrupted" }); return; }
      const models = await this.ctx.providerModels?.("gemini") ?? [];
      const model = this.ctx.job.model;
      if (model) {
        if (!models.some(item => item.id === model || item.model === model)) throw Object.assign(Error(`Gemini model unavailable: ${model}`), { kind: "modelUnavailable" });
        await this.selectModel(model,this.ctx.job.effort);
      }
      if (this.goal && (this.ctx.job.goalResumeAfterQuota || this.ctx.job.goalResumeAfterModelChange)) {
        if (shouldPauseGeminiGoalOnBudget(this.goal)) {
          this.goal.status = goalBudgetState(this.goal) === "limited" ? "budgetLimited" : "blocked";
          this.goal.updatedAt = Date.now();
          this.syncGoal();
          this.ctx.job.goalResumeAfterQuota = false;
          this.ctx.job.goalResumeAfterModelChange = false;
          this.ctx.job.goalStartRequested = false;
          this.finish({ kind: "goalStopped", model: this.model });
          return;
        }
        if (
          (this.ctx.job.goalResumeAfterQuota && ["active", "usageLimited"].includes(this.goal.status)) ||
          (this.ctx.job.goalResumeAfterModelChange && ["active", "blocked"].includes(this.goal.status))
        ) {
          this.goal.status = "active";
          this.goal.updatedAt = Date.now();
          this.syncGoal();
        }
        this.ctx.job.goalResumeAfterQuota = false;
        this.ctx.job.goalResumeAfterModelChange = false;
      }
      if (this.goal?.status === "active" && shouldPauseGeminiGoalOnBudget(this.goal)) {
        this.goal.status = goalBudgetState(this.goal) === "limited" ? "budgetLimited" : "blocked";
        this.goal.updatedAt = Date.now();
        this.syncGoal();
        this.ctx.job.goalStartRequested = false;
        this.finish({ kind: "goalStopped", model: this.model });
        return;
      }
      const goalOnly = Boolean(
        this.ctx.job.goalStartRequested &&
        !this.ctx.job.pendingMessage &&
        !this.ctx.job.review &&
        !this.ctx.toolOutput,
      );
      if (goalOnly && this.goal?.status !== "active") {
        this.ctx.job.goalStartRequested = false;
        this.finish({
          kind: this.goal?.status === "complete" ? "completed" : "goalStopped",
          model: this.model,
        });
        return;
      }
      if (this.ctx.job.goalStartRequested) {
        this.ctx.job.goalStartRequested = false;
      }
      const prompt = await this.makeInitialPrompt();
      if (prompt.length) {
        // Match CliWorker: return as soon as ACP has accepted the prompt request,
        // leaving the scheduler free while the turn and any children run.
        await this.beginPrompt(prompt);
      } else this.finish({ kind: "completed", model: this.model });
    } catch (error: any) {
      const outcome = geminiErrorOutcome(error,this.ctx.job.model);
      try { await this.rpc?.close(); } catch (cleanupError) { const failure = new ProcessSafetyError("Gemini startup failed and process cleanup could not be confirmed", cleanupError); this.emit("stopError", failure); this.finish({ kind: "error", error: failure }); throw failure; }
      if (this.ownsProfile) await clearAntigravityCredentials(this.ctx.home).catch(()=>{});
      this.finish(outcome);
      throw outcome.error;
    }
  }
  private configOption(category:string) {
    const options=this.sessionModels?.configOptions;
    return Array.isArray(options)?options.find((option:any)=>option.type==="select" && (option.id===category || option.category===category)):undefined;
  }
  private configValues(option:any):string[] {
    if (!Array.isArray(option?.options)) return [];
    return option.options.flatMap((item:any)=>typeof item?.value==="string"?[item.value]:Array.isArray(item?.options)?item.options.filter((value:any)=>typeof value?.value==="string").map((value:any)=>value.value):[]);
  }
  private async setConfigOption(id:string,value:string) {
    const result=await this.rpc!.call("session/set_config_option",{sessionId:this.sessionId,configId:id,value});
    if (!Array.isArray(result?.configOptions)) throw Object.assign(Error("Antigravity did not confirm its updated session configuration"),{kind:"recoverable"});
    this.sessionModels={...this.sessionModels,configOptions:result.configOptions};
    if (result.configOptions.find((option:any)=>option.id===id)?.currentValue!==value)
      throw Object.assign(Error(`Antigravity did not select the requested ${id}: ${value}`),{kind:"modelUnavailable"});
    return result;
  }
  private async selectModel(model:string,effort="") {
    const suffix=/-(low|medium|high|xhigh|max)$/.exec(model)?.[1];
    if (effort&&suffix&&suffix!==effort) throw Object.assign(Error("模型 ID 与指定思考等级不一致"),{kind:"modelUnavailable"});
    this.selectedConfig=undefined;
    const selector=this.configOption("model"),values=this.configValues(selector);
    const family=suffix?model.slice(0,-suffix.length-1):model;
    const configModel=values.includes(model)?model:values.includes(family)?family:undefined;
    if (selector && configModel) {
      let result=await this.setConfigOption(selector.id,configModel);
      const thought=this.configOption("thought_level"),requested=effort||suffix;
      if (requested && (thought || configModel!==model || !suffix)) {
        if (!thought || !this.configValues(thought).includes(requested)) throw Object.assign(Error(`Antigravity does not expose the requested thinking level: ${requested}`),{kind:"modelUnavailable"});
        result=await this.setConfigOption(thought.id,requested);
      }
      const level=this.configOption("thought_level");
      this.selectedConfig={modelId:selector.id,modelValue:configModel,...(level?{effortId:level.id,effort:String(level.currentValue)}:{})};
      this.model=model;
      this.nativeModel=requested && configModel===family ? `${family}-${requested}` : configModel;
      return result;
    }
    const available=this.sessionModels?.models?.availableModels as {modelId:string}[]|undefined;
    if (!available?.length) throw Object.assign(Error("Antigravity CLI 未返回可核对的模型选择项，请刷新账户后重试"),{kind:"recoverable"});
    let native=model;
    if (effort && !suffix && available.some(item=>item.modelId===`${model}-${effort}`)) native=`${model}-${effort}`;
    else if (effort && !suffix && available.some(item=>item.modelId===model)) throw Object.assign(Error(`Antigravity did not advertise a verifiable thinking level for ${model}`),{kind:"modelUnavailable"});
    if (!available.some(item=>item.modelId===native)) {
      const level=effort||this.sessionModels?.configOptions?.find((option:any)=>option.id==="thought_level")?.currentValue;
      const candidate=level?`${model}-${level}`:undefined;
      const variants=available.filter(item=>item.modelId.replace(/-(low|medium|high|xhigh|max)$/,"")===model);
      native=candidate&&available.some(item=>item.modelId===candidate)?candidate:!effort&&variants.length===1?variants[0].modelId:"";
      if (!native) throw Object.assign(Error(`Antigravity CLI does not expose the requested model/thinking level: ${model} ${effort}`),{kind:"modelUnavailable"});
    }
    const result=await this.rpc!.call("session/set_model",{sessionId:this.sessionId,modelId:native});
    const current=result?.models?.currentModelId;
    if (current&&current!==native) throw Object.assign(Error(`Antigravity CLI selected ${current} instead of requested ${native}`),{kind:"modelUnavailable"});
    this.model=model;this.nativeModel=native;return result;
  }
  private mcpServers() {
    const config: any = this.ctx.config;
    const relay = config?.["mcp_servers.relay_subagents"];
    if (!relay || typeof relay.url !== "string") return [];
    return [{ type: "http", name: "relay_subagents", url: relay.url, headers: Object.entries(relay.headers ?? {}).map(([name, value]) => ({ name, value: String(value) })) }];
  }
  private async makeInitialPrompt() {
    const blocks: any[] = [];
    if (this.ctx.instructions && !this.instructionsInstalled) blocks.push({ type: "text", text: this.ctx.instructions });
    if (this.goal?.status === "active" && !this.ctx.job.review && !this.ctx.toolOutput && !this.ctx.job.completionMarker) {
      const handoff = this.ctx.continuationPrompt ? `${this.ctx.continuationPrompt}\n\n` : this.ctx.job.providerHandoff
        ? `${formatProviderHandoffPrompt(this.ctx.job.providerHandoff)}\n\n`
        : "";
      const goalPrompt = buildGeminiGoalPrompt(this.goal, {
        resumeUncertain: Boolean(this.ctx.job.submissionUncertain),
        userMessage: this.ctx.job.pendingMessage || undefined,
        planMode: Boolean(this.ctx.job.planMode),
      });
      blocks.push({ type: "text", text: `${handoff}${goalPrompt}` });
    } else {
      const task = taskPrompt(this.ctx, Boolean(this.ctx.job.submissionUncertain));
      if (task) blocks.push({ type: "text", text: `User task:\n${task}` });
    }
    for (const attachment of this.ctx.job.attachments || []) {
      if (attachment.type === "mention") blocks.push({type:"text",text:`Attached local file: ${attachment.path}`});
      else {
        const stat=await fs.stat(attachment.path);
        if (!stat.isFile() || stat.size>20*1024*1024) throw Error("Gemini 图片附件必须是小于 20 MiB 的文件");
        const mimeType=({".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp",".gif":"image/gif"} as Record<string,string>)[path.extname(attachment.path).toLowerCase()];
        if (!mimeType) throw Error("Gemini 图片附件格式不支持");
        blocks.push({type:"image",mimeType,data:(await fs.readFile(attachment.path)).toString("base64")});
      }
    }
    if (this.ctx.toolOutput) blocks.push({ type: "text", text: `Tool output (${this.ctx.toolOutput.name}):\n${this.ctx.toolOutput.output}` });
    return blocks;
  }
  private beginPrompt(prompt: any[]) {
    let markStarted!: () => void, markFailed!: (error: Error) => void;
    const started = new Promise<void>((resolve, reject) => { markStarted = resolve; markFailed = reject; });
    this.promptTask = this.runPrompt(prompt, markStarted).catch(error => {
      markFailed(error instanceof Error ? error : Error(String(error)));
      this.emit("log", redact(String(error)));
      this.finish(geminiErrorOutcome(error,this.model));
    });
    return started;
  }
  private syncGoal(emitEvent = true) {
    this.ctx.job.goal = this.goal ? structuredClone(this.goal) : null;
    if (emitEvent) this.emit("goal", this.goal ? structuredClone(this.goal) : null);
  }
  private recordGoalUsage(payload: unknown) {
    if (!this.goal) return;
    const tokens = extractGeminiUsageTokens(payload);
    if (tokens === undefined) return;
    if (!this.goalUsageTrackedInTurn) {
      this.goalUsageTrackedInTurn = true;
      this.turnReportedUsageTokens = tokens;
      this.goal.tokensUsed = Math.max(0, (this.goal.tokensUsed ?? 0) + tokens);
    } else if (tokens > this.turnReportedUsageTokens) {
      const delta = tokens - this.turnReportedUsageTokens;
      this.turnReportedUsageTokens = tokens;
      this.goal.tokensUsed = Math.max(0, (this.goal.tokensUsed ?? 0) + delta);
    } else {
      return;
    }
    this.goal.updatedAt = Date.now();
    this.syncGoal(true);
  }
  private async runPrompt(prompt: any[], onSubmitted?: () => void) {
    if (!this.rpc || !this.sessionId) throw Error("Gemini session is not available");
    const goalActiveAtTurnStart = this.goal?.status === "active";
    if (goalActiveAtTurnStart && shouldPauseGeminiGoalOnBudget(this.goal)) {
      this.goal!.status = goalBudgetState(this.goal!) === "limited" ? "budgetLimited" : "blocked";
      this.goal!.updatedAt = Date.now();
      this.syncGoal();
      this.finish({kind: "goalStopped", model: this.model});
      onSubmitted?.();
      return;
    }
    this.active = true; this.text = ""; this.nativeTurnError = undefined;
    this.toolLabels.clear();
    this.goalUsageTrackedInTurn = false;
    this.turnReportedUsageTokens = 0;
    this.currentMessageId = randomUUID();
    this.messageStarted = false;
    const turnId = randomUUID();
    this.currentTurnId=turnId;this.acceptance=undefined;
    let turnStartedAt: number | undefined;
    const goalIdentity = this.goal ? {createdAt: this.goal.createdAt, objective: this.goal.objective} : undefined;
    let timeAccounted = false;
    const accountGoalTime = () => {
      if (timeAccounted) return; timeAccounted = true;
      // Count interrupted, cancelled and failed time too, once per native prompt.
      // Account before recursion so a continuation's duration cannot be counted twice.
      if (turnStartedAt !== undefined && goalActiveAtTurnStart && this.goal && goalIdentity?.createdAt === this.goal.createdAt && goalIdentity.objective === this.goal.objective) {
        this.goal.timeUsedSeconds = (this.goal.timeUsedSeconds || 0) + Math.max(0, (Date.now() - turnStartedAt) / 1000);
        this.goal.updatedAt = Date.now(); this.syncGoal(false);
      }
    };
    try {
      this.ctx.job.submissionUncertain=true;
      await this.ctx.checkpoint(this.sessionId, turnId, false);
      if (this.stopped || this.settled || !this.ctx.shouldStart()) { onSubmitted?.(); if (!this.settled) this.finish({ kind: "interrupted" }); return; }
      this.emit("chat", "turn/started", { threadId: this.sessionId, turn: { id: turnId, status: "inProgress" } });
      this.startHeartbeat();
      turnStartedAt = Date.now();
      const response = this.rpc.call("session/prompt", { sessionId: this.sessionId, prompt, messageId: this.currentMessageId }, 15 * 60 * 1000);
      onSubmitted?.();
      const result = await response;
      accountGoalTime();
      if (this.settled) return;
      await this.acceptSubmission();
      if (this.settled) return;
      this.recordGoalUsage(result);
      const structuredError = this.nativeTurnError ?? result?.error;
      const warning=classifyAntigravityDiagnostic(this.text);
      const failure=structuredError ? geminiErrorOutcome(structuredError,this.model)
        : result?.stopReason==="error" ? geminiErrorOutcome(result,this.model)
        : warning ? geminiErrorOutcome(Object.assign(Error(warning.message),{kind:warning.kind}),this.model) : undefined;
      if (failure) {
        this.endPromptMessage("interrupted");
        this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: turnId, status: "interrupted" } });
        this.finish(failure);
        return;
      }
      while (this.pendingSteers.size && !this.settled) {
        const pending = [...this.pendingSteers].map(control => control.settled);
        await Promise.all(pending);
      }
      if (this.settled) return;
      if (this.stopped || result?.stopReason === "cancelled") {
        this.endPromptMessage();
        this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: turnId, status: result?.stopReason === "cancelled" ? "interrupted" : "completed" } });
        this.finish({ kind: "interrupted" });
        return;
      }
      const queued = this.queuedTurns.shift();
      if (queued) {
        this.endPromptMessage();
        this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: turnId, status: "completed" } });
        this.activeQueuedTurns.add(queued);
        this.active = false; this.stopHeartbeat();
        try { const value = await this.runPrompt(queued.prompt); queued.resolve(value); }
        catch (e) { queued.reject(e as Error); throw e; }
        finally { this.activeQueuedTurns.delete(queued); }
        return;
      }
      if (
        this.goal?.status === "active" &&
        !this.ctx.job.planMode &&
        !this.ctx.job.review &&
        !this.ctx.toolOutput &&
        !this.ctx.job.completionMarker
      ) {
        const inspection = inspectGeminiGoalResponse(this.text);
        if (inspection.status === "complete") {
          this.text = inspection.displayText;
          this.endPromptMessage();
          this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: turnId, status: "completed" } });
          this.goal.status = "complete";
          this.goal.updatedAt = Date.now();
          this.syncGoal();
          this.finish({ kind: "completed", model: this.model });
          return;
        }
        if (inspection.status === "blocked") {
          this.text = inspection.displayText;
          this.endPromptMessage();
          this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: turnId, status: "completed" } });
          this.goal.status = "blocked";
          this.goal.updatedAt = Date.now();
          this.syncGoal();
          this.finish({ kind: "goalStopped", model: this.model });
          return;
        }
        this.endPromptMessage();
        this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: turnId, status: "completed" } });
        this.emit("goal", structuredClone(this.goal));
        if (shouldPauseGeminiGoalOnBudget(this.goal)) {
          this.goal.status = goalBudgetState(this.goal) === "limited" ? "budgetLimited" : "blocked";
          this.goal.updatedAt = Date.now();
          this.syncGoal();
          this.finish({ kind: "goalStopped", model: this.model });
          return;
        }
        if (this.ctx.shouldStart() && this.goalContinuationSteps < GEMINI_GOAL_MAX_CONTINUATION_STEPS) {
          this.goalContinuationSteps += 1;
          this.emit("stage", "Antigravity 正在持续推进目标");
          this.active = false; this.stopHeartbeat();
          await this.runPrompt([{ type: "text", text: buildGeminiGoalPrompt(this.goal, { continuation: true }) }]);
          return;
        }
        this.goal.status = "blocked";
        this.goal.updatedAt = Date.now();
        this.syncGoal();
        this.finish({ kind: "goalStopped", model: this.model });
        return;
      }
      this.endPromptMessage();
      this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: turnId, status: "completed" } });
      if (
        goalActiveAtTurnStart &&
        this.goal &&
        ["paused", "blocked", "usageLimited", "budgetLimited"].includes(this.goal.status) &&
        !this.ctx.job.planMode &&
        !this.ctx.job.review &&
        !this.ctx.toolOutput &&
        !this.ctx.job.completionMarker
      ) {
        this.finish({ kind: "goalStopped", model: this.model });
        return;
      }
      this.finish({ ...completionOutcome(this.ctx.job, this.text), model: this.model });
    } catch (error) {
      if (this.settled) return;
      if (this.currentTurnId === turnId) {
        this.endPromptMessage("interrupted");
        this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: turnId, status: "interrupted" } });
      }
      const queued = this.queuedTurns.splice(0); for (const turn of queued) turn.reject(error as Error);
      throw error;
    } finally {
      accountGoalTime();
      this.active = false; this.stopHeartbeat();
    }
  }
  private acceptSubmission():Promise<void> {
    if (!this.acceptance) this.acceptance=(async()=>{
      if (!this.sessionId || !this.currentTurnId) return;
      const uncertain=this.ctx.job.submissionUncertain;
      this.ctx.job.submissionUncertain=false;
      try {await this.ctx.checkpoint(this.sessionId,this.currentTurnId,true);}
      catch(error){this.ctx.job.submissionUncertain=uncertain;throw error;}
    })();
    return this.acceptance;
  }
  private endPromptMessage(status = "completed") {
    if (this.currentMessageId) this.emit("chat", "item/completed", { threadId: this.sessionId, turnId:this.currentTurnId, item: { type: "agentMessage", id: this.currentMessageId, text: this.text, phase: "final_answer", status } });
    this.currentMessageId = undefined;
    this.messageStarted = false;
  }
  private startHeartbeat() { this.stopHeartbeat(); this.heartbeat = setInterval(() => this.emit("heartbeat"), 5000); }
  private stopHeartbeat() { if (this.heartbeat) clearInterval(this.heartbeat); this.heartbeat = undefined; }
  private update(params: any) {
    if (!params) return;
    if (params.sessionId && params.sessionId !== this.sessionId) return;
    const update = params.update ?? params;
    if (this.active && !this.settled) {
      this.recordGoalUsage(update);
      this.recordGoalUsage(params);
    }
    const kind = update.sessionUpdate;
    if (kind==="config_option_update" && Array.isArray(update.configOptions)) {
      this.sessionModels={...this.sessionModels,configOptions:update.configOptions};
      if (this.active && this.selectedConfig) {
        const selected=this.selectedConfig;
        const changed=update.configOptions.find((option:any)=>option.id===selected.modelId)?.currentValue!==selected.modelValue ||
          selected.effortId && update.configOptions.find((option:any)=>option.id===selected.effortId)?.currentValue!==selected.effort;
        if (changed) {
          this.cancelSession();
          this.finish({kind:"modelUnavailable",model:this.model,error:Error("Antigravity changed the requested model or thinking level")});return;
        }
      }
      const mode=this.configOption("mode");
      if (this.active && mode && this.ctx.job.planMode && mode.currentValue!=="plan") {
        this.cancelSession();this.finish({kind:"error",error:Error("Antigravity left read-only planning mode")});return;
      }
    }
    // ACP extensions may surface a structured turn error in a notification.
    // Tool-call failures are intentionally excluded: the model can recover
    // from a failed tool and still produce a valid final answer.
    if (kind !== "tool_call" && kind !== "tool_call_update" && update.error) {
      this.nativeTurnError = update.error;
    }
    const reportedModel = kind === "current_model_update" ? update.currentModelId ?? update.modelId : undefined;
    if (reportedModel && this.nativeModel && reportedModel !== this.nativeModel && reportedModel!==this.selectedConfig?.modelValue) {
      this.cancelSession();
      this.active = false; this.stopHeartbeat();
      this.finish({ kind: "modelUnavailable", model: this.model, error: Error(`Gemini CLI selected ${reportedModel} instead of requested ${this.model}`) });
      return;
    }
    if (kind === "agent_message_chunk") {
      if (!this.active || this.settled) return;
      void this.acceptSubmission().catch(error=>this.finish({kind:"error",error}));
      const content = update.content;
      if (content?.type === "text") {
        this.text += content.text ?? "";
        if (this.currentMessageId) {
          if (!this.messageStarted) { this.messageStarted = true; this.emit("chat", "item/started", { threadId: this.sessionId, turnId:this.currentTurnId, item: { type: "agentMessage", id: this.currentMessageId, phase: "final_answer" } }); }
          this.emit("chat", "item/agentMessage/delta", { threadId: this.sessionId, turnId:this.currentTurnId, itemId: this.currentMessageId, delta: content.text ?? "" });
        }
        this.emit("output", content.text ?? ""); this.emit("heartbeat");
      }
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      if (!this.active || this.settled) return;
      void this.acceptSubmission().catch(error=>this.finish({kind:"error",error}));
      const item = update.toolCall ?? update;
      // ACP updates can contain only a status. Keep display metadata per call, never arguments or output.
      const id = item.toolCallId;
      const previous = this.toolLabels.get(id);
      const title = typeof item.title === "string" && item.title.trim() ? item.title : previous?.title;
      const toolKind = typeof item.kind === "string" && item.kind.trim() ? item.kind : previous?.kind;
      const finished = item.status === "completed" || item.status === "failed";
      if (finished) this.toolLabels.delete(id);
      else if (id) this.toolLabels.set(id, { title, kind: toolKind });
      const tool = title ?? toolKind ?? "Antigravity 工具";
      const event = {
        threadId: this.sessionId, turnId: this.currentTurnId,
        item: { type: "mcpToolCall", id, server: "gemini", tool, kind: toolKind, result: item.content, status: item.status },
      };
      const method = kind === "tool_call" ? "item/started" : "item/updated";
      this.emit("chat", method, event);
      this.emit("stage", tool);
      if (finished) this.emit("chat", "item/completed", event);
      this.emit("heartbeat");
    } else if (kind === "current_mode_update" && this.ctx.job.planMode && update.currentModeId !== "plan") {
      this.cancelSession(); this.active = false; this.stopHeartbeat();
      this.finish({ kind: "error", error: Error(`Gemini left read-only plan mode (${update.currentModeId})`) });
    } else this.emit("chat", "session/update", params);
  }
  private async request(msg: any) {
    if (msg.method !== "session/request_permission") { this.rpc?.reject(msg.id, `Unsupported Gemini ACP client request: ${msg.method}`); return; }
    if (this.settled || this.stopped || this.closing) { this.rpc?.respond(msg.id, { outcome: { outcome: "cancelled" } }); return; }
    const tool = msg.params?.toolCall, meta = tool?._meta?.antigravity?.mcp??tool?._meta?.mcp;
    const input=tool?.rawInput??tool?.args;
    const server=meta?.server_name??meta?.serverName??input?.serverName??input?.ServerName??input?.server_name;
    // An explicit server identity takes precedence over a display title.
    const isRelay = server === "relay_subagents" || server === undefined && /^(?:mcp_+)?relay_subagents(?:_+|[.:/])/.test(tool?.name??tool?.title??"");
    const readOnly = Boolean(this.ctx.job.sandbox === "readOnly" || this.ctx.job.planMode);
    const fullAccess = this.ctx.job.sandbox === "dangerFullAccess" && !readOnly;
    const isRead = tool?.kind === "read" || tool?.kind === "search";
    const policyNever = this.ctx.job.approvalPolicy === "never";
    if (isRelay || fullAccess) {
      const options = msg.params?.options ?? [];
      const option = options.find((o: any) => o.kind === "allow_once") ?? options.find((o: any) => o.kind === "allow_always");
      if (option || fullAccess) {
        if (!this.rpc) return;
        this.rpc.respond(msg.id, { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } });
        // ACP responses have no acknowledgement. Report only our selection, not execution.
        if (option?.optionId != null && this.active && this.currentTurnId &&
            (!msg.params?.sessionId || msg.params.sessionId === this.sessionId)) {
          this.emit("chat", "item/completed", {
            threadId: this.sessionId, turnId: this.currentTurnId,
            item: { type: "relayAutoApproval", id: `relayAutoApproval:${randomUUID()}`, text: "已选择自动允许", status: "completed" },
          });
        }
        return;
      }
    }
    if (readOnly && !isRead || policyNever) { this.rpc?.respond(msg.id, { outcome: { outcome: "cancelled" } }); return; }
    const id = String(msg.id); this.requests.set(id, msg.id); this.requestOptions.set(id, msg.params?.options ?? []);
    this.emit("approval", { jobId: this.ctx.job.id, id, method: msg.method, params: msg.params, kind: "command" });
  }
  respond(id: string, value: any) {
    const original = this.requests.get(id); if (original === undefined) throw Error("Gemini approval request expired");
    const optionsFromRequest = this.requestOptions.get(id) ?? [];
    const decision = value?.decision;
    const accepted = decision === "accept" || decision === "acceptForSession" || value?.permissions && Object.keys(value.permissions).length > 0;
    const kind = decision === "acceptForSession" ? "allow_always" : accepted ? "allow_once" : "reject_once";
    const option = optionsFromRequest.find((item: any) => item.kind === kind) ?? optionsFromRequest.find((item: any) => item.kind === "reject_once");
    try { this.rpc?.respond(original, { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } }); }
    catch (error) { this.clearRequests(); throw error; }
    finally { this.resolveRequest(id); }
  }
  private resolveRequest(id: string) {
    if (!this.requests.delete(id)) return;
    this.requestOptions.delete(id); this.emit("approvalResolved", id);
  }
  private clearRequests() {
    const pending = [...this.requests];
    this.requests.clear(); this.requestOptions.clear();
    for (const [id, original] of pending) {
      try { this.rpc?.respond(original, { outcome: { outcome: "cancelled" } }); }
      catch { /* the native connection may already have closed */ }
      this.emit("approvalResolved", id);
    }
  }
  async stop() {
    this.stopped = true;
    const queued = this.queuedTurns.splice(0); for (const turn of queued) turn.reject(Error("Gemini worker stopped"));
    this.clearRequests();
    this.cancelSession();
    this.finish({ kind: "interrupted" });
  }
  async close() {
    this.closing = true;
    this.clearRequests();
    if (!this.settled) {
      this.stopped = true;
      this.cancelSession();
      this.finish({ kind: "interrupted" });
    }
    this.stopHeartbeat();
    try { await this.rpc?.close(); }
    catch (error) { const failure = error instanceof ProcessSafetyError ? error : new ProcessSafetyError("Gemini process cleanup failed", error); this.emit("stopError", failure); throw failure; }
    if (this.ownsProfile) {await clearAntigravityCredentials(this.ctx.home);this.ownsProfile=false;}
  }
  async quota() { return {}; }
  async steer(text: string): Promise<void> {
    if (!this.rpc||!this.sessionId||!this.active) throw Error("Antigravity 没有可修正方向的活动回合");
    if (this.requests.size) throw Error("Antigravity 正在等待审批，请先答复审批或 interrupt 当前任务后再发送 steer。");
    return this.sendSteer(text);
  }
  private sendSteer(text: string): Promise<void> {
    const rpc = this.rpc!;
    const sessionId = this.sessionId!;
    let acknowledge!: () => void;
    let rejectAcknowledgement!: (error: Error) => void;
    let acknowledged = false;
    const dispatched = new Promise<void>((resolve, reject) => { acknowledge = resolve; rejectAcknowledgement = reject; });
    // A caller may deliberately fire-and-forget steer; retain rejection for
    // awaiters without allowing an ignored dispatch promise to go unhandled.
    void dispatched.catch(() => {});
    let resolveSettled!: () => void;
    let completed = false;
    let pending!: PendingSteer;
    const settle = () => {
      if (completed) return;
      completed = true;
      this.pendingSteers.delete(pending);
      resolveSettled();
    };
    pending = {
      settled: new Promise<void>(resolve => { resolveSettled = resolve; }),
      cancel: error => {
        if (!acknowledged) rejectAcknowledgement(error);
        settle();
      }
    };
    this.pendingSteers.add(pending);
    let native: Promise<unknown>;
    try {
      native = rpc.call("session/prompt", { sessionId, prompt: [{ type: "text", text: `Parent instructions:\n${text}` }] }, 15 * 60 * 1000);
    } catch (error) {
      settle();
      throw error;
    }
    // The caller can persist its request id immediately while this worker
    // retains ownership of the native turn and its eventual failure.
    void Promise.resolve(native).then(value => {
      const failure = this.promptFailure(value);
      settle();
      if (failure) {
        const error = failure.error instanceof Error ? failure.error : Error(String(failure.error ?? failure.kind));
        if (!acknowledged) rejectAcknowledgement(error);
        this.failSteer(failure);
      } else if (!acknowledged) acknowledge();
    }, error => {
      settle();
      const failure = error instanceof Error ? error : Error(String(error));
      if (!acknowledged) rejectAcknowledgement(failure);
      this.failSteer(geminiErrorOutcome(failure, this.model));
    }).catch(error => {
      settle();
      const failure = error instanceof Error ? error : Error(String(error));
      if (!acknowledged) rejectAcknowledgement(failure);
      this.failSteer(geminiErrorOutcome(failure, this.model));
    });
    queueMicrotask(() => { acknowledged = true; if (this.pendingSteers.has(pending)) acknowledge(); });
    return dispatched;
  }
  private promptFailure(result: any): Outcome | undefined {
    const structured = this.nativeTurnError ?? result?.error;
    const warning = classifyAntigravityDiagnostic(this.text);
    const failure = structured ? geminiErrorOutcome(structured, this.model)
      : result?.stopReason === "error" ? geminiErrorOutcome(result, this.model)
      : warning ? geminiErrorOutcome(Object.assign(Error(warning.message), { kind: warning.kind }), this.model) : undefined;
    return failure;
  }
  private failSteer(outcome: Outcome) {
    if (this.settled) return;
    this.cancelSession();
    try {
      if (this.currentMessageId) this.endPromptMessage("interrupted");
      if (this.currentTurnId) this.emit("chat", "turn/completed", { threadId: this.sessionId, turn: { id: this.currentTurnId, status: "interrupted" } });
    } finally { this.finish(outcome); }
  }
  private cancelSession() {
    try { if (this.rpc && this.sessionId) this.rpc.notify("session/cancel", { sessionId: this.sessionId }); }
    catch { /* process cleanup and the worker outcome must not depend on cancellation delivery */ }
  }
  async operation(method: string, params: Record<string, unknown>) {
    if (method === "thread/goal/get" || method === "thread/goal/set" || method === "thread/goal/clear") {
      const res = applyGeminiGoalCommand(this.ctx.job, method, params);
      this.goal = res.goal ? structuredClone(res.goal) : null;
      this.emit("goal", this.goal ? structuredClone(this.goal) : null);
      return res;
    }
    if (!this.rpc || !this.sessionId) throw Error("Gemini session is not available");
    if (method === "model/list") return { data: await this.ctx.providerModels?.("gemini") ?? [] };
    if (method === "session/set_model") {
      const model = String(params.modelId ?? params.model ?? "");
      const models = await this.ctx.providerModels?.("gemini") ?? [];
      if (!models.some(item => item.id === model || item.model === model)) throw Object.assign(Error(`Gemini model unavailable: ${model}`), { kind: "modelUnavailable" });
      return this.selectModel(model,String(params.effort??""));
    }
    if (method === "session/cancel") return this.rpc.notify("session/cancel", { sessionId: this.sessionId });
    if (method === "turn/start") {
      const input = Array.isArray(params.input) ? params.input as any[] : [];
      const toolOutput = params.toolOutput as { name: string; output: string } | undefined;
      const prompt = [...input.filter(item => item?.type === "text"), ...(toolOutput ? [{ type: "text", text: `Tool output (${toolOutput.name}):\n${toolOutput.output}` }] : [])];
      if (this.active) return new Promise((resolve, reject) => this.queuedTurns.push({ prompt, resolve, reject }));
      await this.beginPrompt(prompt); return this.promptTask;
    }
    throw Error(`Unsupported Gemini worker operation: ${method}`);
  }
  private finish(outcome: Outcome) {
    if (this.settled) return;
    if (outcome.kind === "quota" && this.goal && ["active", "usageLimited"].includes(this.goal.status)) {
      this.ctx.job.goalResumeAfterQuota = true;
      this.goal.status = "usageLimited";
      this.goal.updatedAt = Date.now();
      this.syncGoal();
    }
    this.settled = true;
    this.active = false;
    this.clearRequests();
    this.stopHeartbeat();
    const controlError = outcome.error instanceof Error ? outcome.error : Error("Gemini worker stopped before completing the steering request");
    for (const control of [...this.pendingSteers]) control.cancel(controlError);
    for (const turn of this.activeQueuedTurns) {
      if (outcome.kind === "completed") turn.resolve(undefined);
      else turn.reject(controlError);
    }
    this.activeQueuedTurns.clear();
    for (const turn of this.queuedTurns.splice(0)) turn.reject(outcome.error instanceof Error ? outcome.error : Error("Antigravity turn stopped before accepting the queued report"));
    this.settle(outcome);
  }
}
export const createGeminiWorker = (ctx: WorkerContext) => new GeminiWorker(ctx);
