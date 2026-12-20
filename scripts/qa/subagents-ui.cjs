const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || 'playwright');
const { fixture } = require('./windows-workspace.cjs');
const root = path.resolve(__dirname, '../..');
function subagentFixture() {
  const original = window.relay.command, read = window.relay.snapshot;
  const policies = new Map(); window.subagentCalls = [];
  window.relay.snapshot = async () => {
    const state = await read();
    for (const job of state.jobs) if (policies.has(job.id)) Object.assign(job, policies.get(job.id));
    state.accounts = [{ id:'11111111-1111-4111-8111-111111111111', identity:'weekly', label:'Weekly-only QA', email:'weekly@invalid.test', plan:'plus', enabled:true, status:'ready', failureCount:0, blockedUntil:null, limitMode:'weeklyOnly', quotas:{codex:{limitId:'codex',primary:{usedPercent:6,windowDurationMins:10080,resetsAt:Date.now()+86400000},secondary:null,observedAt:Date.now(),reached:false}} }];
    return state;
  };
  window.relay.command = async (name,args) => {
    if (name === 'chat.subagents') {
      window.subagentCalls.push(args);
      const tokens = args.argument.trim().split(/\s+/).filter(Boolean);
      const action = ['on','off','status'].includes(tokens[0]) ? tokens.shift() : 'on';
      let policy = {maxAgents:10};
      while(tokens.length) { const key=tokens.shift(),value=tokens.shift(); policy[key==='--max'?'maxAgents':key==='--model'?'model':'effort']=key==='--max'?Number(value):value; }
      const old=policies.get(args.id)||{multiAgent:false,subagentPolicy:{maxAgents:10}};
      if(action!=='status') policies.set(args.id,{multiAgent:action==='on',subagentPolicy:action==='on'?policy:old.subagentPolicy});
      const current=policies.get(args.id)||old;
      return {enabled:current.multiAgent,policy:current.subagentPolicy,agents:[]};
    }
    if(name==='chat.submission.identity')return '22222222-2222-4222-8222-222222222222';
    return original(name,args);
  };
}
(async()=>{
  const output=path.join(root,'qa-output/subagents'); await fs.mkdir(output,{recursive:true});
  const server=http.createServer(async(request,response)=>{
    try{
      const relative=new URL(request.url,'http://localhost').pathname;
      const file=relative==='/'?'index.html':relative.slice(1);
      const destination=path.resolve(root,'dist/renderer',file),base=path.resolve(root,'dist/renderer')+path.sep;
      if(!destination.startsWith(base))throw Error('Invalid path');
      const bytes=await fs.readFile(destination);
      response.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});
      response.end(bytes);
    }catch{response.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser; const errors=[]; const report={status:'running',checks:[]};
  try{
    browser=await chromium.launch({executablePath:process.env.RELAY_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
    const page=await browser.newPage({viewport:{width:1360,height:920}});
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(fixture,{theme:'dark',language:'zh-CN'});
    await page.addInitScript(subagentFixture);
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const input=page.getByRole('textbox',{name:'消息',exact:true}); await input.waitFor();
    const slash=async(text)=>{await input.fill(text);await input.press('Enter');};
    await slash('/subagent on --max 4 --model test-model --effort high');
    await page.getByText('子代理已启用 · 4',{exact:true}).waitFor();
    assert.equal(await input.inputValue(),'');
    assert.equal(await page.evaluate(()=>window.subagentCalls[0].argument),'on --max 4 --model test-model --effort high');
    report.checks.push('slash enable and explicit model/effort');
    await page.screenshot({path:path.join(output,'subagents-enabled.png')});
    await slash('/subagent off'); await page.getByText('子代理已关闭',{exact:true}).waitFor();
    report.checks.push('slash disable');
    const count=await page.evaluate(()=>window.subagentCalls.length);
    await slash('/subagent on --max 11');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(()=>window.subagentCalls.length),count);
    assert.equal(await input.inputValue(),'/subagent on --max 11');
    report.checks.push('invalid limits retain draft and do not change permission');
    await slash('/logout');
    const card=page.locator('.account-settings-list section').filter({hasText:'Weekly-only QA'});
    await card.waitFor();
    assert.match(await card.innerText(),/无此限额/);
    const rows=card.locator('.account-quota');
    assert.match(await rows.nth(0).innerText(),/此账户无 5 小时额度窗口/);
    assert.match(await rows.nth(1).innerText(),/本周剩余[\s\S]*94%/);
    await page.screenshot({path:path.join(output,'weekly-only-account.png')});
    report.checks.push('weekly primary displays 94% in weekly row and no 5-hour limit');
    assert.deepEqual(errors,[]); report.status='passed';
  }catch(error){report.status='failed';report.failure=error.stack;report.pageErrors=errors;process.exitCode=1;}
  finally{
    await browser?.close();await new Promise(resolve=>server.close(resolve));
    await fs.writeFile(path.join(output,'ui-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  }
})();
