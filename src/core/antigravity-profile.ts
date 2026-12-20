import {promises as fs} from "node:fs";
import os from "node:os";
import path from "node:path";
import type {Job} from "../shared/types";

export const antigravityTokenFile=(home:string)=>path.join(home,".gemini","antigravity-cli","antigravity-oauth-token");
function inheritedAntigravityEnvironment():NodeJS.ProcessEnv {
  const env:NodeJS.ProcessEnv={};
  for (const [key,value] of Object.entries(process.env)) {
    if (/^(GEMINI_|GOOGLE_|AGY_|ANTIGRAVITY_|CLOUDSDK_|SSH_CLIENT$|SSH_CONNECTION$|SSH_TTY$|HOME$|USERPROFILE$|APPDATA$|LOCALAPPDATA$|CODEX_HOME$|OPENAI_API_KEY$|CODE_ASSIST_)/i.test(key)) continue;
    env[key]=value;
  }
  return env;
}
/**
 * Keep worker configuration in a private profile. Omit SSH_CLIENT so agy
 * can use the current sign-in from the operating-system credential store.
 */
export function cockpitAntigravityEnvironment(home:string,cockpitHome=os.homedir()):NodeJS.ProcessEnv {
  const sharedHome=path.resolve(cockpitHome);
  return {...inheritedAntigravityEnvironment(),HOME:sharedHome,USERPROFILE:sharedHome,
    APPDATA:process.env.APPDATA||path.join(sharedHome,"AppData","Roaming"),LOCALAPPDATA:process.env.LOCALAPPDATA||path.join(sharedHome,"AppData","Local"),
    ANTIGRAVITY_GEMINI_DIR:path.join(home,".gemini"),AGY_CLI_DISABLE_AUTO_UPDATE:"true",NO_BROWSER:"true"};
}
export async function prepareAntigravityProfile(home:string,job:Job,relay?:{url:string;headers?:Record<string,string>}) {
  const app=path.dirname(antigravityTokenFile(home)),config=path.join(home,".gemini","config");
  await fs.mkdir(app,{recursive:true,mode:0o700});await fs.mkdir(config,{recursive:true,mode:0o700});
  // An old profile token must never override the native shared sign-in.
  await clearAntigravityCredentials(home);
  const readOnly=job.sandbox==="readOnly"||job.planMode;
  const fullAccess=job.sandbox==="dangerFullAccess"&&!readOnly;
  await fs.writeFile(path.join(app,"settings.json"),JSON.stringify({
    // Planning asks for approval before execution; file permissions alone must
    // not put ordinary read-only reviews and Relay delegation behind that gate.
    agentMode:job.planMode?"plan":readOnly||job.approvalPolicy==="never"?"accept-edits":"",
    toolPermission:fullAccess?"always-proceed":job.approvalPolicy!=="never"?"request-review":"proceed-in-sandbox",
    enableTerminalSandbox:!fullAccess,allowNonWorkspaceAccess:fullAccess,
    permissions:{allow:["mcp(relay_subagents/*)"],deny:readOnly?["write_file(*)","command(*)","unsandboxed(*)"]:[],ask:[]},
    useG1Credits:false,notifications:false,showTips:false,showFeedbackSurvey:false
  }),{mode:0o600});
  // ACP's --agent resolver can silently fall back even when `agy agents`
  // discovers a Markdown agent. Enforce Relay's boundaries with the native
  // permission engine and documented PreToolUse hooks instead.
  const forbidden=["invoke_subagent","define_subagent","manage_subagents","send_message","schedule","swarm",
    ...(readOnly?["write_to_file","replace_file_content","multi_replace_file_content","write_file","edit_file","run_command","manage_task","generate_image"]:[])];
  const policy=JSON.stringify({decision:"deny",reason:"This action is managed by Supercode. Use the relay_subagents MCP tools for delegation and obey the worker file permissions."});
  const helper=path.join(app,process.platform==="win32"?"relay-policy.ps1":"relay-policy.sh");
  await fs.writeFile(helper,process.platform==="win32"?`$null = [Console]::In.ReadToEnd()\nWrite-Output '${policy}'\n`:`#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${policy}'\n`,{mode:0o700});
  const command=process.platform==="win32"?`powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${helper}"`:`/bin/sh '${helper.replace(/'/g,"'\\''")}'`;
  await fs.writeFile(path.join(config,"hooks.json"),JSON.stringify({"relay-worker-policy":{PreToolUse:[{matcher:`^(${forbidden.join("|")})$`,hooks:[{type:"command",command,timeout:10}]}]}}),{mode:0o600});
  const relayTools=["spawn_agent","list_agents","get_agent","list_models","send_message","wait_agents","read_messages","terminate_agent","report"];
  await fs.writeFile(path.join(config,"mcp_config.json"),JSON.stringify({mcpServers:relay?{relay_subagents:{serverUrl:relay.url,headers:relay.headers??{},tools:Object.fromEntries(relayTools.map(name=>[name,{eager:true}]))}}:{}}),{mode:0o600});
  await fs.rm(path.join(config,"agents","relay-managed.md"),{force:true});
  // Relay already owns exactly one CLI process per session. The private MCP
  // config also supports eager schemas without a second ACP worker process.
  return ["acp","--gemini-dir",path.join(home,".gemini"),"--disable-telemetry",...(job.cwd?["--add-dir",job.cwd]:[]),...(!fullAccess?["--sandbox"]:[])];
}
export async function clearAntigravityCredentials(home:string) {
  await fs.rm(antigravityTokenFile(home),{force:true});
}
