import { promises as fs, constants } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ChatItem, Job } from "../shared/types";
import type { ContextSource, ContextReadCursor } from "../shared/context-continuation";
import { providerOf } from "../shared/providers";
import { type Chats, jsonLines } from "./chat";
import { ensureConversationTranscript } from "./provider-handoff";
import { buildContextContinuation, confirmContextContinuation, readContextContinuationSource, type ContextContinuationSources } from "./context-continuation";
import { normalizeTeamScope } from "./team-scope";

const sensitive = /(?:^|[\\/])(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|auth\.json|credentials?(?:\.[^/\\]*)?|id_(?:rsa|ed25519)|[^/\\]*\.(?:pem|key|pfx|p12))(?:$|[\\/])/i;
async function selectedFiles(root: Job, job: Job): Promise<Pick<ContextContinuationSources, "selectedFiles" | "omittedSensitiveFiles">> {
  const child = root.subagentTeam?.agents.find(agent => agent.id === job.id);
  const task = child?.teamTask && root.teamExecution?.tasks.find(task => task.id === child.teamTask!.taskId);
  const contract = task?.revisions.find(revision => revision.revision === child!.teamTask!.revision);
  const paths = new Set<string>();
  for (const ref of contract?.inputs || []) if (ref.kind === "file" && ref.path) paths.add(ref.path);
  for (const attachment of job.attachments || []) if (attachment.type === "mention") {
    const relative = path.relative(job.cwd, attachment.path);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) paths.add(relative);
  }
  const rows: Array<{path: string; text: string}> = [];
  // Classify before applying the read limit so excluded paths never become file placeholders.
  const omittedSensitiveFiles = [...paths].filter(relative => sensitive.test(relative)).map(relative => relative.replaceAll("\\", "/"));
  const readablePaths = [...paths].filter(relative => !sensitive.test(relative));
  for (const relative of readablePaths.slice(60)) rows.push({path: relative.replaceAll("\\", "/"), text: "[unverified: selected-file limit is 60; inspect this file explicitly]"});
  for (const relative of readablePaths.slice(0, 60)) {
    let file: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      await normalizeTeamScope(job.cwd, {mode: "read", paths: [{path: relative, kind: "file"}]});
      const rootPath = await fs.realpath(job.cwd), target = await fs.realpath(path.resolve(rootPath, relative));
      const within = path.relative(rootPath, target);
      if (!within || within.startsWith("..") || path.isAbsolute(within)) throw Error("接续文件超出工作区");
      if (sensitive.test(within)) { omittedSensitiveFiles.push(relative.replaceAll("\\", "/")); continue; }
      const before = await fs.stat(target);
      if (!before.isFile() || before.size > 64 * 1024) { rows.push({path: relative.replaceAll("\\", "/"), text: "[unverified: selected file is not a small text file; inspect explicitly]"}); continue; }
      file = await fs.open(target, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
      const opened = await file.stat();
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw Error("接续文件在读取前变化");
      const bytes = await file.readFile(), after = await file.stat();
      if (bytes.length !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || await fs.realpath(path.resolve(rootPath, relative)) !== target) throw Error("接续文件在读取中变化");
      const text = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
      rows.push({path: relative.replaceAll("\\", "/"), text});
    } catch (error) {
      rows.push({path: relative.replaceAll("\\", "/"), text: `[unverified: ${error instanceof Error ? error.message : String(error)}]`});
    } finally { await file?.close(); }
  }
  return {selectedFiles: rows, omittedSensitiveFiles};
}
export async function continuationSources(root: Job, job: Job, home: string, chats: Chats): Promise<ContextContinuationSources> {
  await ensureConversationTranscript(chats, root, home);
  await chats.flush(root.id);
  // Walk the existing complete durable journal, not a count/timestamp tail.
  // Revised old IDs remain visible even if hundreds of newer rows arrived.
  const byId = new Map<string, ChatItem>();
  for await (const row of jsonLines(chats.file(root.id))) {
    if (!row || typeof row.id !== "string") continue;
    byId.delete(row.id); byId.set(row.id, row);
  }
  const contextualJob = job === root ? job : {...job, goal: root.goal, teamExecution: root.teamExecution,
    goalRevision: root.goalRevision, goalCleared: root.goalCleared,
    subagentTeam: root.subagentTeam, stopIntent: root.stopIntent, controlRevision: root.controlRevision};
  return {job: contextualJob, conversationId: root.id, items: [...byId.values()], transcriptPath: chats.file(root.id),
    reports: root.subagentTeam?.messages || [], ...await selectedFiles(root, job)};
}
export async function prepareTeamContinuation(options: {root: Job; job: Job; home: string; rootHome: string; chats: Chats; persist(): Promise<void>}) {
  const {root, job} = options;
  // No extra journal/file reads for ordinary conversations without handoff/team/goal recovery.
  if (!root.teamExecution && !job.providerHandoff && !(providerOf(job) === "gemini" && job.goal && (job.goalStartRequested || job.goalResumeAfterQuota || job.goalResumeAfterModelChange))) return;
  const sources = await continuationSources(root, job, options.rootHome, options.chats);
  const startupId = randomUUID();
  const built = buildContextContinuation({...sources, state: job.contextContinuation, target: {provider: providerOf(job),
    runtimeHomeId: path.basename(options.home), startupId, nativeSessionId: job.threadId}});
  const previous = job.contextContinuation;
  job.contextContinuation = built.state;
  try { await options.persist(); } catch (error) { job.contextContinuation = previous; throw error; }
  let acknowledged = false;
  return {prompt: built.prompt, confirm: async (nativeSessionId: string) => {
    if (acknowledged || !built.checkpointId) return;
    // Never let an old acknowledgement overwrite a newer startup's baseline.
    const before = job.contextContinuation;
    if (!before || before.generated?.target.startupId !== startupId) throw Error("接续启动回执已过期");
    const confirmed = confirmContextContinuation(before, {jobId: job.id, conversationId: root.id,
      startupId, checkpointId: built.checkpointId, nativeSessionId});
    job.contextContinuation = confirmed;
    try { await options.persist(); } catch (error) { job.contextContinuation = before; throw error; }
    acknowledged = true;
  }};
}
export async function readTeamContinuation(options: {root: Job; home: string; chats: Chats}, input: {source?: string; sourceId?: string; cursor?: ContextReadCursor; characters?: number}) {
  const source = input.source || "control";
  if (!["messages", "control", "tasks", "reports", "files"].includes(source)) throw Error("未知接续内容分类");
  return readContextContinuationSource(await continuationSources(options.root, options.root, options.home, options.chats),
    {source: source as ContextSource, id: input.sourceId, cursor: input.cursor, limit: input.characters});
}
