/** Pure mutations of a transaction draft. The caller serializes, persists, then launches.
* Request receipts are checked before optimistic versions, allowing durable replay.
*/
import {
  createHash
} from "node:crypto";
import {
  z
} from "zod";
import {
  providerSchema
} from "../shared/providers";
import {
  validateDependencies
} from "../shared/task-dependencies";
import type {
  Job
} from "../shared/types";
import type { SubagentMessage } from "../shared/subagents";
import { teamClaimInputSchema } from "../shared/team-claims";
import type {
  TeamExecutionState, TeamTaskContract, TeamTask, TeamAttempt, TeamReference, TeamBlocker, TeamReceipt, TeamTaskSummary
} from "../shared/team-execution";
const id = z.string().trim().min(1).max(120);
const revision = z.number().int().positive();
const path = z.object({
  path: z.string().min(1).max(4096), kind: z.enum(["file", "directory"])
}).strict();
export const teamReferenceSchema = z.object({
  kind: z.enum(["task","artifact","evidence","report","file"]), id, taskId: id.optional(), revision: revision.optional(), attemptId: id.optional(), fingerprint: z.string().max(256).optional(), path: z.string().max(4096).optional()
}).strict();
const assignment = z.object({
  provider: providerSchema.optional(), model: z.string().min(1).max(200).optional(), effort: z.string().min(1).max(100).optional(), name: z.string().max(200).optional()
}).strict();
export const teamContractSchema = z.object({
  id, revision, objective: z.string().trim().min(1).max(32000), inputs: z.array(teamReferenceSchema).max(200).default([]),
  dependsOn: z.array(z.object({
    taskId:id,condition:z.enum(["accepted","produced"]).default("accepted"),revision:revision.optional()
  }).strict()).max(20).default([]),
  artifacts:z.array(z.object({
    id,description:z.string().min(1).max(4000),path:z.string().max(4096).optional(),kind:z.enum(["file","directory","report"]),required:z.boolean().default(true)
  }).strict()).max(100).default([]),
  conditions:z.array(z.object({
    id,text:z.string().min(1).max(4000),kind:z.enum(["artifact","verification","review","manual"]),artifactIds:z.array(id).max(100).optional()
  }).strict()).max(100).default([]),
  scope:z.discriminatedUnion("mode",[z.object({
    mode:z.literal("undeclared")
  }).strict(),z.object({
    mode:z.literal("read"),paths:z.array(path).max(200)
  }).strict(),z.object({
    mode:z.literal("write"),paths:z.array(path).max(200),readPaths:z.array(path).max(200).optional()
  }).strict()]).default({
    mode:"undeclared"
  }),
  assignment:assignment.optional(),reserveTokens:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),goalRevision:revision.optional(),
  repairOf:z.object({taskId:id,revision,attemptId:id.optional(),claimId:id.optional(),gaps:z.array(z.string().min(1).max(4000)).max(100)}).strict().optional(),
}).strict().superRefine((c,ctx)=>{
  for(const artifact of c.artifacts) if(artifact.kind!=="report"&&!artifact.path?.trim())ctx.addIssue({code:"custom",message:`Artifact ${artifact.id} requires a path`});
  if(c.artifacts.filter(a=>a.kind==="file"&&a.path).length>30)ctx.addIssue({code:"custom",message:"At most 30 file artifacts per task (existing delivery verifier limit)"});
  for(const field of ["artifacts","conditions"] as const) if(new Set(c[field].map(x=>x.id)).size!==c[field].length) ctx.addIssue({
    code:"custom",message:`Duplicate ${field} IDs`
  });
  for(const condition of c.conditions) if(condition.artifactIds?.some(a=>!c.artifacts.some(x=>x.id===a))) ctx.addIssue({
    code:"custom",message:"Unknown condition artifact"
  });
});
export const teamPlanSchema=z.object({
  requestId:id,expectedVersion:z.number().int().nonnegative(),title:z.string().trim().min(1).max(500).optional(),tasks:z.array(teamContractSchema).min(1).max(500)
}).strict();
export const teamControlSchema=z.object({
  requestId:id,expectedVersion:z.number().int().nonnegative(),action:z.enum(["continue","pause","cancel","retry","repair","reconcile","recheck"]),taskId:id.optional(),revision:revision.optional()
}).strict();
export const teamAttemptRequestSchema=z.object({
  requestId:id,expectedVersion:z.number().int().nonnegative(),taskId:id,revision,attemptId:id,admissionId:id,assignment:assignment.optional()
}).strict();
export type TeamAttemptIdentity={
  taskId:string;
  revision:number;
  attemptId:string
};
const clone=<T>(x:T):T=>structuredClone(x);
function canonical(value:unknown):string { if(Array.isArray(value))return `[${value.map(canonical).join(",")}]`; if(value&&typeof value==="object")return `{${Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;return JSON.stringify(value)??"null"; }
export const teamFingerprint=(x:unknown)=>createHash("sha256").update(canonical(x)).digest("hex");
/** Delivery acknowledgement is mutable transport metadata, not report content. */
export const teamReportFingerprint=(message:SubagentMessage)=>teamFingerprint({id:message.id,agentId:message.agentId,name:message.name,kind:message.kind,text:message.text,at:message.at});
export const teamAcceptanceId=(attemptId:string)=>`accept:${teamFingerprint(attemptId).slice(0,40)}`;
function task(state:TeamExecutionState,taskId:string){
  const t=state.tasks.find(t=>t.id===taskId);
  if(!t)throw Error(`Unknown team task ${taskId}`);
  return t;
}
export function currentContract(t:TeamTask){
  const c=t.revisions.find(c=>c.revision===t.currentRevision);
  if(!c)throw Error(`Missing contract ${t.id}@${t.currentRevision}`);
  return c;
}
function replay(state:TeamExecutionState,command:{
  requestId:string;
  expectedVersion:number
},operation:string){
  const fingerprint=teamFingerprint(command);
  const receipt=state.receipts.find(r=>r.requestId===command.requestId);
  if(receipt){
    if(receipt.fingerprint!==fingerprint||receipt.operation!==operation)throw Error("Request ID reused with different content");
    return receipt;
  }
  if(state.revision!==command.expectedVersion)throw Error(`Stale team version: expected ${command.expectedVersion}, current ${state.revision}`);
  return undefined;
}
function commit(state:TeamExecutionState,command:{
  requestId:string
},operation:string,now:number,result:Partial<TeamReceipt>={
}){
  state.revision++;
  state.updatedAt=now;
  const receipt:TeamReceipt={
    ...result,requestId:command.requestId,fingerprint:teamFingerprint(command),operation,version:state.revision
  };
  state.receipts.push(receipt);
  refreshTeamState(state);
  return receipt;
}
export function createTeamState(input:{
  id:string;
  jobId:string;
  title?:string;
  now:number
}):TeamExecutionState{
  return {
    version:1,revision:0,id:id.parse(input.id),jobId:id.parse(input.jobId),title:input.title||"Team plan",planRevision:0,paused:false,createdAt:input.now,updatedAt:input.now,tasks:[],receipts:[]
  };
}
function validatePlan(tasks:TeamTask[]){
  const jobs=tasks.map(t=>({
    id:t.id,dependsOn:currentContract(t).dependsOn.map(d=>d.taskId)
  })) as Job[];
  for(const t of tasks){
    const c=currentContract(t);
    validateDependencies(jobs,t.id,c.dependsOn.map(d=>d.taskId));
    for(const d of c.dependsOn)if(d.revision&&!tasks.find(x=>x.id===d.taskId)?.revisions.some(r=>r.revision===d.revision))throw Error(`Unknown upstream revision ${d.taskId}@${d.revision}`);
  }
}
export function applyTeamPlan(state:TeamExecutionState,input:unknown,now:number){
  const command=teamPlanSchema.parse(input);
  const old=replay(state,command,"plan");
  if(old)return old;
  if(new Set(command.tasks.map(t=>t.id)).size!==command.tasks.length)throw Error("Duplicate task IDs");
  const next=clone(state.tasks);
  for(const c of command.tasks){
    const t=next.find(t=>t.id===c.id);
    if(!t){
      if(c.revision!==1)throw Error("New tasks start at revision 1");
      next.push({
        id:c.id,currentRevision:1,revisions:[clone(c)],attempts:[],state:"waiting",claims:[],acceptances:[],blockers:[],createdAt:now,updatedAt:now
      });
      continue;
    }
    const existing=t.revisions.find(r=>r.revision===c.revision);
    if(existing){
      if(teamFingerprint(existing)!==teamFingerprint(c)||c.revision!==t.currentRevision)throw Error("Contract revisions are immutable");
      continue;
    }
    if(c.revision!==t.currentRevision+1)throw Error("Contract revisions must be consecutive");
    t.revisions.push(clone(c));
    t.currentRevision=c.revision;
    t.updatedAt=now;
    t.staleReason=undefined;
    t.blockers=t.blockers.filter(b=>b.code!=="evidence");
    for(const a of t.acceptances)if(a.staleAt===undefined){
      a.staleAt=now;
      a.staleReason="Contract revised";
    }
  }
  if(next.length>500)throw Error("Team plan supports at most 500 logical tasks");
  validatePlan(next);
  state.tasks=next;
  if(command.title)state.title=command.title;
  state.planRevision++;
  return commit(state,command,"plan",now,{
    result:{
      expectedVersion:command.expectedVersion
    }
  });
}
function active(t:TeamTask){
  return t.attempts.find(a=>a.scopeHeld||a.process==="running"||a.process==="exit_unknown"||a.status==="reserved"||a.status==="starting");
}
function accepted(t:TeamTask,rev:number){
  return t.acceptances.find(a=>a.revision===rev&&a.staleAt===undefined&&t.attempts.some(x=>x.id===a.attemptId&&x.revision===rev&&x.status==="produced"&&x.process==="exited"));
}
function produced(t: TeamTask, rev: number) {
  const latest = t.attempts.filter(a => a.revision === rev).at(-1);
  return latest?.status === "produced" && latest.process === "exited" && !latest.observationPending &&
    !t.blockers.some(b => b.code === "evidence" && (!b.attemptId || b.attemptId === latest.id)) &&
    latest.artifacts.some(r => ["artifact", "file", "report"].includes(r.kind)) ? latest : undefined;
}
/** Pending prerequisites/capacity can become ready without a new user decision. */
export function teamWaitingState(blockers: TeamBlocker[]): "waiting" | "blocked" {
  return blockers.every(b => ["dependency", "scope_conflict", "agent_limit"].includes(b.code)) ? "waiting" : "blocked";
}
/** Produced edges require explicit artifact references plus confirmed exit. */
export function dependencyBlockers(state:TeamExecutionState,taskId:string,seen:string[]=[]):TeamBlocker[]{
  const t=task(state,taskId);
  if(seen.includes(taskId))return [{
    code:"dependency",message:"Dependency cycle",chain:[...seen,taskId]
  }];
  return currentContract(t).dependsOn.flatMap<TeamBlocker>(d=>{
    const parent=state.tasks.find(t=>t.id===d.taskId);
    const chain=[...seen,taskId,d.taskId];
    if(!parent)return [{
      code:"dependency" as const,message:"Missing upstream task",taskId:d.taskId,chain
    }];
    const rev=d.revision??parent.currentRevision;
    if(d.revision&&d.revision!==parent.currentRevision)return [{
      code:"upstream_stale" as const,message:"Pinned upstream contract was revised",taskId:d.taskId,chain
    }];
    if(parent.cancelledAt===undefined&&(d.condition==="accepted"?accepted(parent,rev):produced(parent,rev)))return [];
    const last=parent.attempts.filter(a=>a.revision===rev).at(-1);
    const nested=dependencyBlockers(state,parent.id,[...seen,taskId]);
    const failed=parent.cancelledAt!==undefined||last?.status==="failed"||last?.status==="cancelled"||nested.some(b=>b.code==="upstream_failed");
    return [{
      code:failed?"upstream_failed" as const:"dependency" as const,message:`Upstream ${d.taskId} requires ${d.condition}`,taskId:d.taskId,attemptId:last?.id,chain:nested.find(b=>b.code==="upstream_failed")?.chain??chain,action:"dependency" as const
    }];
  });
}
export function refreshTeamState(state:TeamExecutionState){
  for(const t of state.tasks){
    const a=t.attempts.find(a=>a.id===t.currentAttemptId);
    const running=active(t);
    const external=t.blockers.filter(b=>!["dependency","upstream_failed","upstream_stale","paused","cancelled","exit_unknown"].includes(b.code));
    t.blockers=[...dependencyBlockers(state,t.id),...external];
    if(state.paused)t.blockers.push({
      code:"paused",message:"Team paused",action:"resume"
    });
    if(t.cancelledAt!==undefined){
      t.state="cancelled";
      t.blockers.push({
        code:"cancelled",message:"Task cancelled"
      });
    }
    else if(running){
      t.state="running";
      if(running.process==="exit_unknown")t.blockers.push({
        code:"exit_unknown",message:"Process exit requires reconciliation",attemptId:running.id,action:"reconcile"
      });
    }
    else if(accepted(t,t.currentRevision))t.state="accepted";
    else if(a?.revision===t.currentRevision&&a.status==="produced"&&a.process==="exited")t.state=a.observationPending||t.claims.some(c=>c.attemptId===a.id)?"verifying":"produced";
    else if(a?.revision===t.currentRevision&&(a.status==="failed"||a.status==="cancelled"||a.status==="uncertain"))t.state="blocked";
    else if(t.blockers.length)t.state=teamWaitingState(t.blockers);
    else t.state="ready";
  }
  return state;
}
export function requestTeamAttempt(state:TeamExecutionState,input:unknown,now:number){
  const command=teamAttemptRequestSchema.parse(input);
  const old=replay(state,command,"attempt");
  if(old){
    const a=task(state,old.taskId!).attempts.find(a=>a.id===old.attemptId);
    if(!a)throw Error("Receipt attempt missing; reconcile required");
    return {
      receipt:old,attempt:a,replayed:true
    };
  }
  const t=task(state,command.taskId);
  if(t.currentRevision!==command.revision)throw Error("Stale task revision");
  if(t.cancelledAt!==undefined)throw Error("Cancellation requires explicit retry");
  if(state.paused||state.recoveryIssue)throw Error("Team paused or requires reconciliation");
  if(active(t))throw Error("Task already has a live or uncertain attempt");
  if(accepted(t,t.currentRevision))throw Error("Accepted task cannot rerun");
  if(dependencyBlockers(state,t.id).length||t.blockers.some(b=>!["paused","dependency","upstream_failed","upstream_stale"].includes(b.code)))throw Error("Task has admission blockers");
  if(state.tasks.some(t=>t.attempts.some(a=>a.id===command.attemptId||a.admissionId===command.admissionId)))throw Error("Attempt/admission identity reused");
  const prior=t.attempts.filter(a=>a.revision===t.currentRevision).at(-1);
  if(prior){
    const previous=state.receipts.find(r=>r.attemptId===prior.id);
    const retry=[...state.receipts].reverse().find(r=>r.operation==="control"&&r.taskId===t.id&&r.result?.action==="retry");
    if(!retry||retry.version<=(previous?.version??0))throw Error("Explicit retry required");
  }
  const c=currentContract(t);
  const upstream=c.dependsOn.map(d=>{
    const p=task(state,d.taskId),rev=d.revision??p.currentRevision;
    const a=d.condition==="accepted"?p.attempts.find(a=>a.id===accepted(p,rev)?.attemptId):produced(p,rev);
    return {
      kind:"task" as const,id:p.id,taskId:p.id,revision:rev,attemptId:a?.id
    };
  });
  const a:TeamAttempt={
    id:command.attemptId,requestId:command.requestId,admissionId:command.admissionId,taskId:t.id,revision:t.currentRevision,contract:clone(c),...clone(command.assignment??c.assignment??{
    }),status:"reserved",process:"not_started",scopeHeld:true,createdAt:now,upstream:clone([...c.inputs,...upstream]),artifacts:[]
  };
  t.attempts.push(a);
  t.currentAttemptId=a.id;
  t.updatedAt=now;
  return {
    receipt:commit(state,command,"attempt",now,{
      taskId:t.id,attemptId:a.id
    }),attempt:a,replayed:false
  };
}
export type TeamAttemptUpdate={
  status?:TeamAttempt["status"];
  process?:TeamAttempt["process"];
  agentId?:string;
  nativeOutcome?:string;
  reportMessageId?:number;
  artifacts?:TeamReference[];
  error?:string;
  usage?:TeamAttempt["usage"]
};
/** Callback identity addresses its original snapshot, never the latest attempt. Exit is monotonic. */
export function updateTeamAttempt(state:TeamExecutionState,identity:TeamAttemptIdentity,update:TeamAttemptUpdate,now:number){
  const t=task(state,identity.taskId),a=t.attempts.find(a=>a.id===identity.attemptId&&a.revision===identity.revision);
  if(!a)throw Error("Unknown attempt identity");
  if(a.process==="exited"&&update.process&&update.process!=="exited")throw Error("Confirmed exit cannot regress");
  if(a.process==="exited"&&update.status&&update.status!==a.status)throw Error("Terminal attempt status cannot change");
  if(update.status==="produced"&&(update.process??a.process)!=="exited")throw Error("Produced requires confirmed exit");
  if(update.artifacts)teamReferenceSchema.array().parse(update.artifacts);
  const before=teamFingerprint(a);
  Object.assign(a,clone(update));
  if(t.cancelledAt!==undefined)a.status="cancelled";
  if(a.process==="running")a.startedAt??=now;
  if(a.process==="exited"){
    a.scopeHeld=false;
    a.exitConfirmedAt??=now;
    a.finishedAt??=now;
    if(["reserved","starting","running"].includes(a.status))a.status="uncertain";
  }
  else if(a.process==="exit_unknown"){
    a.scopeHeld=true;
    if(t.cancelledAt===undefined)a.status="uncertain";
  }
  if(before===teamFingerprint(a))return a;
  t.updatedAt=now;
  state.revision++;
  state.updatedAt=now;
  refreshTeamState(state);
  return a;
}
export function applyTeamControl(state:TeamExecutionState,input:unknown,now:number){
  const command=teamControlSchema.parse(input),old=replay(state,command,"control");
  if(old)return old;
  const t=command.taskId?task(state,command.taskId):undefined;
  if(t&&["cancel","retry","repair"].includes(command.action)&&command.revision!==t.currentRevision)throw Error("Stale or missing task revision");
  switch(command.action){
    case "pause":state.paused=true;
    break;
    case "continue":if(state.recoveryIssue)throw Error("Reconcile recovery issue first");
    state.paused=false;
    break;
    case "cancel":for(const x of t?[t]:state.tasks){
      x.cancelledAt??=now;
      x.updatedAt=now;
      for(const a of x.attempts)if(a.process!=="exited")a.status="cancelled";
    }
    break;
    case "retry":if(!t)throw Error("Retry requires taskId");
    if(accepted(t,t.currentRevision)||active(t))throw Error("Task cannot retry");
    if(dependencyBlockers(state,t.id).length)throw Error("Upstream dependencies unresolved");
    t.cancelledAt=undefined;
    t.staleReason=undefined;
    t.currentAttemptId=undefined;
    t.blockers=t.blockers.filter(b=>!["budget","account","model","agent_limit","scope_conflict","cancelled","evidence","reconcile"].includes(b.code));
    break;
    case "repair":throw Error("Repair requires an explicit new contract through team.plan");
    case "reconcile":if(state.tasks.some(t=>t.attempts.some(a=>a.process==="exit_unknown")))throw Error("Confirm all unknown exits before reconciliation");
    state.recoveryIssue=undefined;
    break;
    case "recheck":break;
  }
  return commit(state,command,"control",now,{
    taskId:t?.id,result:{
      action:command.action
    }
  });
}
export function summarizeTeam(state:TeamExecutionState):TeamTaskSummary[]{
  const copy=refreshTeamState(clone(state));
  return copy.tasks.map<TeamTaskSummary>(t=>{
    const c=currentContract(t),a=t.attempts.find(a=>a.id===t.currentAttemptId);
    return {
      id:t.id,revision:t.currentRevision,objective:c.objective.length>400?c.objective.slice(0,400)+"…":c.objective,state:t.state,dependencies:clone(c.dependsOn),agentId:a?.agentId,attemptId:a?.id,process:a?.process,
      scope:c.scope.mode==="undeclared"?{mode:"undeclared"}:c.scope.mode==="read"?{mode:"read",paths:clone(c.scope.paths.slice(0,6))}:{mode:"write",paths:clone(c.scope.paths.slice(0,6)),readPaths:clone(c.scope.readPaths?.slice(0,6))},
      scopeTruncated:c.scope.mode!=="undeclared"&&(c.scope.paths.length>6||c.scope.mode==="write"&&(c.scope.readPaths?.length||0)>6),
      blockerCount:t.blockers.length,blockers:clone(t.blockers.slice(0,8)).map(b=>({...b,message:b.message.slice(0,800),chain:b.chain?.slice(0,20)})),usage:a?.usage,hasReport:!!a?.reportMessageId,hasClaims:t.claims.length>0,staleReason:t.staleReason?.slice(0,800),repairOf:t.repairOf?{...t.repairOf,gaps:t.repairOf.gaps.slice(0,3).map(gap=>gap.slice(0,400))}:undefined
    };
  });
}
/** Recovery never treats lost runtime handles as proof of exit;
accepted work is retained. */
export function recoverTeamState(state:TeamExecutionState,now:number){
  validateTeamState(state);
  let changed=false;
  for(const t of state.tasks)for(const a of t.attempts)if(a.process!=="exited"&&(a.scopeHeld||["reserved","starting","running","uncertain"].includes(a.status))){
    const before=teamFingerprint(a);
    a.process="exit_unknown";
    a.scopeHeld=true;
    if(t.cancelledAt===undefined)a.status="uncertain";
    changed=changed||before!==teamFingerprint(a)||!state.recoveryIssue;
  }
  if(changed){
    state.revision++;
    state.updatedAt=now;
    state.recoveryIssue="Recovered attempts require confirmed process exit";
  }
  refreshTeamState(state);
  return state;
}
/** Validates persisted invariants;
unknown schema versions fail closed, without silent reset. */
export function validateTeamState(state:TeamExecutionState){
  if(state.version!==1||!Number.isSafeInteger(state.revision)||state.revision<0||!Array.isArray(state.tasks)||!Array.isArray(state.receipts))throw Error("Unsupported or malformed team state");
  const ids=new Set<string>(),attemptIds=new Set<string>(),requests=new Set<string>(),claimIds=new Set<string>(),claimRequests=new Set<string>();
  for(const t of state.tasks){
    id.parse(t.id);
    if(ids.has(t.id))throw Error("Duplicate task ID");
    ids.add(t.id);
    if(!Array.isArray(t.attempts)||!Array.isArray(t.acceptances)||!Array.isArray(t.claims)||!Array.isArray(t.blockers))throw Error("Malformed task history");
    if(!Array.isArray(t.revisions)||!t.revisions.length)throw Error("Missing contract history");
    const revs=new Set<number>();
    for(const c of t.revisions){
      teamContractSchema.parse(c);
      if(c.id!==t.id||revs.has(c.revision))throw Error("Corrupt contract history");
      revs.add(c.revision);
    }
    if(t.currentRevision!==Math.max(...revs)||[...revs].sort((a,b)=>a-b).some((r,i)=>r!==i+1))throw Error("Nonconsecutive revision history");
    currentContract(t);
    for(const a of t.attempts){
      if(attemptIds.has(a.id)||a.taskId!==t.id||!revs.has(a.revision)||teamFingerprint(a.contract)!==teamFingerprint(t.revisions.find(c=>c.revision===a.revision)))throw Error("Corrupt attempt snapshot");
      attemptIds.add(a.id);
      z.enum(["not_started","running","exit_unknown","exited"]).parse(a.process);
      z.enum(["reserved","starting","running","produced","failed","cancelled","uncertain"]).parse(a.status);
      id.parse(a.id);
      id.parse(a.requestId);
      id.parse(a.admissionId);
      teamReferenceSchema.array().parse(a.artifacts);
      teamReferenceSchema.array().parse(a.upstream);
      if(a.process==="exited"&&a.scopeHeld)throw Error("Exited attempt retains lease");
      if(a.status==="produced"&&a.process!=="exited")throw Error("Produced attempt has no confirmed exit");
    }
    if(t.currentAttemptId&&!t.attempts.some(a=>a.id===t.currentAttemptId))throw Error("Missing current attempt");
    for(const claim of t.claims){
      id.parse(claim.id); z.string().regex(/^[a-f0-9]{64}$/).parse(claim.fingerprint);
      teamClaimInputSchema.parse({requestId:claim.requestId,expectedVersion:0,taskId:claim.taskId,revision:claim.revision,
        attemptId:claim.attemptId,goalRevision:claim.goalRevision,conditions:claim.conditions,artifacts:claim.artifacts,decision:claim.decision});
      z.enum(["user","agent"]).parse(claim.actor);z.enum(["accepted","rejected","stale"]).parse(claim.status);
      teamReferenceSchema.array().parse(claim.upstream);
      if(claimIds.has(claim.id)||claimRequests.has(claim.requestId)||claim.taskId!==t.id||
        !t.attempts.some(a=>a.id===claim.attemptId&&a.revision===claim.revision))throw Error("Corrupt claim identity");
      claimIds.add(claim.id);claimRequests.add(claim.requestId);
      if(!Array.isArray(claim.observations)||!Array.isArray(claim.gaps))throw Error("Malformed claim evidence");
      for(const observation of claim.observations){
        id.parse(observation.id);z.enum(["delivery","verification","artifact","report","manual"]).parse(observation.kind);
        z.enum(["verified","unverified","changed"]).parse(observation.status);
        if(observation.fingerprint!==undefined)z.string().regex(/^[a-f0-9]{64}$/).parse(observation.fingerprint);
      }
      if(claim.actor==="agent"&&(claim.decision==="accept"||claim.conditions.some(c=>c.evidence.some(e=>e.kind==="manual"))))throw Error("Agent claim contains user acceptance");
      if(claim.status==="accepted"&&(claim.gaps.length||!claim.observations.length||claim.observations.some(o=>o.status!=="verified")))throw Error("Accepted claim has unverified evidence");
      const receipt=state.receipts.find(r=>r.requestId===claim.requestId);
      if(!receipt||receipt.operation!=="claim"||receipt.taskId!==t.id||receipt.attemptId!==claim.attemptId||receipt.result?.claimId!==claim.id)throw Error("Claim has no matching durable receipt");
    }
    const acceptedAttempts=new Set<string>();
    for(const a of t.acceptances){
      const claim=t.claims.find(c=>c.id===a.claimId);
      if(a.id!==teamAcceptanceId(a.attemptId)||a.taskId!==t.id||acceptedAttempts.has(a.attemptId)||
        !t.attempts.some(x=>x.id===a.attemptId&&x.revision===a.revision)||!claim||claim.attemptId!==a.attemptId||claim.revision!==a.revision)throw Error("Acceptance references missing or inconsistent claim");
      acceptedAttempts.add(a.attemptId);teamReferenceSchema.array().parse(a.evidence);
      if(a.acceptedBy!==(claim.decision==="accept"?"user":"evidence"))throw Error("Acceptance actor differs from its claim");
      if(a.staleAt===undefined){
        if(claim.status!=="accepted")throw Error("Current acceptance references a noncurrent claim");
        const evidence=claim.observations.map(o=>({kind:o.kind==="artifact"?"artifact":"evidence",id:o.id,taskId:t.id,revision:a.revision,attemptId:a.attemptId,fingerprint:o.fingerprint,path:o.path}));
        if(teamFingerprint(a.evidence)!==teamFingerprint(evidence))throw Error("Acceptance evidence differs from its verified observations");
      }
    }
  }
  for(const r of state.receipts){
    if(requests.has(r.requestId)||r.version>state.revision)throw Error("Corrupt request receipt");
    requests.add(r.requestId);
    if(r.attemptId&&!state.tasks.some(t=>t.id===r.taskId&&t.attempts.some(a=>a.id===r.attemptId)))throw Error("Receipt references missing attempt");
  }
  validatePlan(state.tasks);
  return state;
}
/** Free-text delegation stays outside the graph unless an explicit structured contract exists. */
export function parseOptionalTeamContract(value:unknown):TeamTaskContract|undefined{
  return value===undefined?undefined:teamContractSchema.parse(value);
}
export function migrateTeamState(value:unknown):TeamExecutionState|undefined{
  if(value===undefined||value===null)return undefined;
  return validateTeamState(clone(value as TeamExecutionState));
}
