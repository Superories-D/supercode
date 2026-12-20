import { EventEmitter } from "node:events";
import type { Approval, Job, Quota } from "../shared/types";
import type {Provider, GeminiCredentials, ProviderModel} from "../shared/providers";
export interface WorkerAuth {
  cockpitCodex?: import("../shared/types").Account["cockpitCodex"];
  accessToken: string;
  chatgptAccountId: string;
  chatgptPlanType: string;
  provider?: Provider;
  gemini?: GeminiCredentials;
  // This is an authorization source selector, never a credential value.
  antigravityAuthSource?: "cockpit";
}
export interface ChildRuntime {
  auth: WorkerAuth;
  cli: string;
  serviceTier?: string;
  models?: ProviderModel[];
  refresh(): Promise<WorkerAuth>;
  release(outcome?: Outcome): Promise<void>;
}
export interface Outcome {
  model?: string;
  kind:
    | "completed"
    | "quota"
    | "interrupted"
    | "recoverable"
    | "error"
    | "incomplete"
    | "goalStopped"
    | "teamStopped"
    | "modelUnavailable"
    | "modelRoute";
  error?: unknown;
}
export interface Worker extends EventEmitter {
  done: Promise<Outcome>;
  start(auth: WorkerAuth): Promise<void>;
  stop(): Promise<void>;
  close(): Promise<void>;
  quota(): Promise<Record<string, Quota>>;
  respond(id: string, value: unknown): void;
  switchMainProvider?(input: {home: string; prepare: () => Promise<void>}): Promise<void>;
  inspect?(): Promise<unknown>;
  show?(): Promise<void>;
  steer?(
    text: string,
    attachments: import("../shared/types").ChatAttachment[],
  ): Promise<void>;
  operation?(method: string, params: Record<string, unknown>): Promise<unknown>;
  agentControl?(
    threadId: string,
    action: "send" | "interrupt",
    text?: string,
  ): Promise<unknown>;
}
export interface WorkerContext {
  /** Resolved for the selected account. Job.serviceTier remains the durable override. */
  serviceTier?: string;
  geminiCli?: string;
  providerModels?(provider?: Provider): Promise<ProviderModel[]>;
  // Delegation lists the provider pool; native workers still use their account's catalog.
  subagentModelCatalog?(provider: Provider): Promise<ProviderModel[]>;
  // A same-provider child must be admitted before starting with the root credentials.
  canStartChild?(job: Job): boolean;
  childRuntime?(job: Job): Promise<ChildRuntime>;
  team?: import("./team-execution-service").TeamExecutionService;
  projectBudgetAdmission?: string;
  continuationPrompt?: string;
  prepareContinuation?(job: Job, home: string): Promise<{prompt: string; confirm(nativeSessionId: string): Promise<void>} | undefined>;
  config?: Record<string, unknown>;
  instructions?: string;
  toolOutput?: { name: string; output: string };
  persist?(): Promise<void>;
  domain?(owner?:import("./windows-domain").WindowsDomainOwner):Promise<void>;
  job: Job;
  home: string;
  cli: string;
  resumePrompt: string;
  // A native automatic turn can start before pending user input is accepted.
  // Pass false to retain that input while recording the active turn.
  checkpoint(
    threadId: string,
    turnId?: string,
    submitted?: boolean,
  ): Promise<void>;
  shouldStart(): boolean;
  refresh(): Promise<WorkerAuth>;
}
export type WorkerFactory = (ctx: WorkerContext) => Worker;
export function approvalFrom(
  jobId: string,
  id: string,
  method: string,
  params: unknown,
): Approval {
  const kind =
    method === "item/commandExecution/requestApproval"
      ? "command"
      : method === "item/fileChange/requestApproval"
        ? "file"
        : method === "item/tool/requestUserInput"
          ? "input"
          : method === "item/permissions/requestApproval"
            ? "permissions"
            : method === "mcpServer/elicitation/request"
              ? "elicitation"
              : "unsupported";
  return { jobId, id, method, params, kind };
}
