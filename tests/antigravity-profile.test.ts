import {afterEach,describe,expect,it,vi} from "vitest";
import {promises as fs} from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {cockpitAntigravityEnvironment,antigravityTokenFile,clearAntigravityCredentials,prepareAntigravityProfile} from "../src/core/antigravity-profile";

const roots:string[]=[];
async function root(){const value=await fs.mkdtemp(path.join(os.tmpdir(),"relay-agy-profile-"));roots.push(value);return value;}
afterEach(async()=>{vi.unstubAllEnvs();for(const value of roots.splice(0))await fs.rm(value,{recursive:true,force:true});});

describe("managed Antigravity profile",()=>{
  it("removes stale profile tokens and blocks native recursive delegation",async()=>{
    const home=await root();
    await fs.mkdir(path.dirname(antigravityTokenFile(home)),{recursive:true});
    await fs.writeFile(antigravityTokenFile(home),"obsolete fixture");
    const args=await prepareAntigravityProfile(home,{sandbox:"workspaceWrite",approvalPolicy:"on-request"} as any,{url:"http://127.0.0.1:12345/team",headers:{Authorization:"private-relay"}});
    await expect(fs.access(antigravityTokenFile(home))).rejects.toMatchObject({code:"ENOENT"});
    const hooks=JSON.parse(await fs.readFile(path.join(home,".gemini","config","hooks.json"),"utf8"));
    const policy=hooks["relay-worker-policy"].PreToolUse[0],matcher=new RegExp(policy.matcher);
    for(const name of ["invoke_subagent","define_subagent","manage_subagents","send_message","schedule","swarm"])expect(matcher.test(name)).toBe(true);
    for(const name of ["run_command","write_to_file","mcp_relay_subagents_spawn_agent","mcp__relay_subagents__report"])expect(matcher.test(name)).toBe(false);
    expect(policy.hooks[0].command).toContain("relay-policy");
    expect(args).toEqual(["acp","--gemini-dir",path.join(home,".gemini"),"--disable-telemetry","--sandbox"]);
    const servers=JSON.parse(await fs.readFile(path.join(home,".gemini","config","mcp_config.json"),"utf8")).mcpServers;
    expect(servers).toMatchObject({relay_subagents:{serverUrl:"http://127.0.0.1:12345/team",headers:{Authorization:"private-relay"},tools:{spawn_agent:{eager:true},get_agent:{eager:true},report:{eager:true}}}});
    expect(Object.keys(servers.relay_subagents.tools)).toEqual(["spawn_agent","list_agents","get_agent","list_models","send_message","wait_agents","read_messages","terminate_agent","report"]);
  });

  it.each(["on-request","never"])("uses always-proceed for full access with %s",async approvalPolicy=>{
    const home=await root();
    const args=await prepareAntigravityProfile(home,{sandbox:"dangerFullAccess",approvalPolicy} as any);
    const settings=JSON.parse(await fs.readFile(path.join(home,".gemini","antigravity-cli","settings.json"),"utf8"));
    expect(settings).toMatchObject({toolPermission:"always-proceed",enableTerminalSandbox:false,allowNonWorkspaceAccess:true});
    expect(args).not.toContain("--sandbox");
  });

  it("retains planning restrictions even when the job also requests full access",async()=>{
    const home=await root();
    const args=await prepareAntigravityProfile(home,{sandbox:"dangerFullAccess",planMode:true,approvalPolicy:"never"} as any);
    const settings=JSON.parse(await fs.readFile(path.join(home,".gemini","antigravity-cli","settings.json"),"utf8"));
    expect(settings).toMatchObject({agentMode:"plan",toolPermission:"proceed-in-sandbox",enableTerminalSandbox:true,allowNonWorkspaceAccess:false});
    expect(settings.permissions.deny).toContain("command(*)");
    expect(args).toContain("--sandbox");
  });

  it.each([
    {name:"ordinary read-only execution",planMode:false,agentMode:"accept-edits"},
    {name:"explicit planning",planMode:true,agentMode:"plan"},
  ])("keeps native write restrictions while selecting $name",async({planMode,agentMode})=>{
    const home=await root();
    const run=vi.fn();
    await prepareAntigravityProfile(home,{sandbox:"readOnly",planMode,approvalPolicy:"on-request"} as any);
    const hooks=JSON.parse(await fs.readFile(path.join(home,".gemini","config","hooks.json"),"utf8"));
    const matcher=new RegExp(hooks["relay-worker-policy"].PreToolUse[0].matcher);
    for(const forbidden of ["write_to_file","replace_file_content","multi_replace_file_content","run_command","invoke_subagent"])expect(matcher.test(forbidden)).toBe(true);
    for(const allowed of ["view_file","grep_search","mcp__relay_subagents__report"])expect(matcher.test(allowed)).toBe(false);
    const settings=JSON.parse(await fs.readFile(path.join(home,".gemini","antigravity-cli","settings.json"),"utf8"));
    expect(settings.agentMode).toBe(agentMode);
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["write_file(*)","command(*)"]));
    expect(run).not.toHaveBeenCalled();
  });

  it("removes only the access token on cleanup, leaving profile policy available",async()=>{
    const home=await root();await prepareAntigravityProfile(home,{sandbox:"workspaceWrite"} as any);
    const settings=path.join(home,".gemini","antigravity-cli","settings.json");
    await fs.writeFile(antigravityTokenFile(home),"stale fixture");
    await clearAntigravityCredentials(home);
    await expect(fs.access(antigravityTokenFile(home))).rejects.toThrow();
    await expect(fs.access(settings)).resolves.toBeUndefined();
  });

  it("keeps no-approval workspace commands inside the native sandbox and emits a working deny hook",async()=>{
    const home=await root();await prepareAntigravityProfile(home,{sandbox:"workspaceWrite",approvalPolicy:"never"} as any);
    const app=path.join(home,".gemini","antigravity-cli");
    const settings=JSON.parse(await fs.readFile(path.join(app,"settings.json"),"utf8"));
    expect(settings).toMatchObject({agentMode:"accept-edits",toolPermission:"proceed-in-sandbox",allowNonWorkspaceAccess:false});
    const helper=path.join(app,process.platform==="win32"?"relay-policy.ps1":"relay-policy.sh");
    const args=process.platform==="win32"?["-NoLogo","-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",helper]:[helper];
    const output=execFileSync(process.platform==="win32"?"powershell.exe":"/bin/sh",args,{input:JSON.stringify({toolCall:{name:"invoke_subagent"},lastUserInput:"x".repeat(160000)}),encoding:"utf8",windowsHide:true,timeout:10000});
    expect(JSON.parse(output)).toMatchObject({decision:"deny",reason:expect.stringContaining("relay_subagents")});
  });

  it("strips inherited provider credentials while keeping the native sign-in environment",async()=>{
    const home=await root();
    for(const [key,value] of Object.entries({AGY_TOKEN:"foreign",AGY_PROXY:"foreign",ANTIGRAVITY_GEMINI_DIR:"foreign",GOOGLE_API_KEY:"foreign",GOOGLE_CLOUD_ACCESS_TOKEN:"foreign",GOOGLE_GEMINI_BASE_URL:"foreign",GEMINI_API_KEY:"foreign",GEMINI_CLI_HOME:"foreign",CODEX_HOME:"foreign",SSH_CLIENT:"foreign",HOME:"foreign",USERPROFILE:"foreign",APPDATA:"foreign"}))vi.stubEnv(key,value);
    const nativeHome=await root();
    const env=cockpitAntigravityEnvironment(home,nativeHome);
    for(const key of ["AGY_TOKEN","AGY_PROXY","GOOGLE_API_KEY","GOOGLE_CLOUD_ACCESS_TOKEN","GOOGLE_GEMINI_BASE_URL","GEMINI_API_KEY","GEMINI_CLI_HOME","CODEX_HOME"])expect(env[key]).toBeUndefined();
    expect(env.HOME).toBe(nativeHome);expect(env.USERPROFILE).toBe(nativeHome);expect(env.APPDATA).toBe("foreign");
    expect(env.SSH_CLIENT).toBeUndefined();expect(env.ANTIGRAVITY_GEMINI_DIR).toBe(path.join(home,".gemini"));expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
  });
});
