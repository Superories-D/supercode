// Actual production UI journeys. Domain mutations below occur through visible
// controls; direct IPC is used only to inspect resulting durable state.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), { randomUUID } = require('node:crypto'), { pathToFileURL } = require('node:url');
const quote = value => JSON.stringify(value);
const targetKey = target => target.kind === 'screen' ? `screen:${target.screen}` : target.kind === 'job' ? `job:${target.jobId}` : target.kind === 'projectTool' ? `tool:${target.projectId}:${target.tab}:${target.recordKind || ''}:${target.recordId || ''}` : target.kind === 'evidence' ? `evidence:${target.projectId}:${target.itemId}:${target.tab}:${target.runId || ''}` : `work:${target.projectId}:${target.itemId || ''}:${target.runId || ''}:${target.tab}:${target.reference?.kind || ''}:${target.reference?.id || ''}`;

function controls({ driver, input, button }) {
  const closeDialogs = async () => { for (let i = 0; i < 5 && await driver.evaluate("!!document.querySelector('dialog[open]')"); i++) { await driver.key('Escape'); await new Promise(resolve => setTimeout(resolve, 100)); } assert.equal(await driver.evaluate("!!document.querySelector('dialog[open]')"), false, 'Dialogs must close through their real controls'); };
  const palette = async (query = '') => {
    await driver.key('k', 2, 'KeyK');
    await driver.until("!!document.querySelector('[data-testid=work-navigator-query]')&&!document.querySelector('[data-testid=work-navigator-query]').disabled");
    await input('.wwn-toolbar select', 'all'); await input('[data-testid=work-navigator-query]', query);
  };
  const choose = async (target, query = '') => {
    await palette(query); const selector = `[data-navigation-key=${quote(targetKey(target))}]`;
    await driver.until(`!!document.querySelector(${quote(selector)})`); await driver.click(selector);
  };
  const navigate = async (target, query = '') => { await choose(target, query); await driver.until("!document.querySelector('[data-testid=windows-work-navigator]')"); };
  const tool = async tab => { await driver.click(`[data-project-tool-nav=${quote(tab)}]`); await driver.until(`document.querySelector('[data-testid=mission-project-tool-content]')?.dataset.projectTool===${quote(tab)}`); };
  return { closeDialogs, palette, choose, navigate, tool };
}

async function navigationSmoke(context) {
  const { driver, input, screenshot, report } = context, ui = controls(context), metrics = await driver.evaluate('window.qa.metrics()'), project = metrics.workbench.projects[0], item = metrics.workbench.items.find(item => item.title === '交付 Windows 桌面工作区');
  await ui.palette('交付 Windows 桌面工作区'); await driver.until("document.querySelectorAll('[data-testid=work-navigator-results] [role=option]').length>0");
  assert.equal(await driver.evaluate("document.activeElement?.dataset.testid==='work-navigator-query'"), true, 'Palette input receives native focus after preferences load');
  assert.equal(await driver.evaluate("(()=>{const a=document.querySelector('.windows-work-navigator .wwn-search kbd').getBoundingClientRect(),b=document.querySelector('dialog[open] .modal-close').getBoundingClientRect();return a.right>b.left&&a.left<b.right&&a.bottom>b.top&&a.top<b.bottom})()"), false, 'Native close button does not cover the command shortcut');
  await screenshot('unified-navigation');
  await input('[data-testid=work-navigator-query]', 'QA_NO_MATCH_4f70c77c');
  await driver.until("document.querySelectorAll('[data-testid=work-navigator-results] [role=option]').length===0");
  await driver.key('Enter'); assert.equal(await driver.evaluate("!!document.querySelector('[data-testid=windows-work-navigator]')"), true, 'Enter cannot choose an invisible substitute');
  await driver.key('Escape');
  await ui.navigate({ kind: 'screen', screen: 'portfolio' }, 'portfolio'); await driver.until("!!document.querySelector('[data-testid=portfolio-goal-table] tbody tr[data-item-id]')");
  await input('[data-testid=portfolio-query]', item.title); await driver.until("document.querySelectorAll('[data-testid=portfolio-goal-table] tbody tr[data-item-id]').length===1"); await screenshot('portfolio');
  await ui.navigate({ kind: 'screen', screen: 'attention' }, 'attention'); await driver.until("!!document.querySelector('[data-testid=windows-attention]')"); await screenshot('attention');
  await ui.navigate({ kind: 'screen', screen: 'search' }, 'search'); await driver.until("!!document.querySelector('[data-testid=windows-evidence-search]')");
  await input('.wes-query input', item.title); await driver.click('.wes-query button[type=submit]'); await driver.until("!!document.querySelector('.wes-results article button')"); await driver.click('.wes-results article button'); await driver.until("!!document.querySelector('.wes-detail pre')"); await screenshot('evidence-search');
  await driver.click('.wes-detail-actions button:first-child'); await driver.until(`document.querySelector('[data-testid=mission-work-detail]')?.getAttribute('aria-label')===${quote(item.title)}`);
  await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'health' }, 'health'); await driver.until("!!document.querySelector('[data-testid=windows-consistency]')");
  const available = await driver.evaluate("[...document.querySelectorAll('[data-project-tool-nav]')].map(e=>e.dataset.projectToolNav)");
  for (const tab of available) {
    await ui.tool(tab); await driver.until("!document.querySelector('.wm-project-tool-content [aria-busy=true]')", 20000);
    assert.equal(await driver.evaluate("(()=>{const e=document.querySelector('.wm-project-tool-content');return e.scrollWidth>e.clientWidth+2})()"), false, `Project tool content fits: ${tab}`);
    assert.equal(await driver.evaluate("(()=>{const a=document.querySelector('.wm-project-tools').getBoundingClientRect(),b=document.querySelector('dialog[open] .modal-close').getBoundingClientRect();return a.top<b.bottom})()"), false, 'Project tools reserve a separate close-control area');
    await screenshot(`project-tool-${tab}`);
  }
  await ui.closeDialogs();
  const before = await driver.evaluate('(async()=>{const m=await window.qa.metrics();return m.workviews.historyIndex})()');
  assert(before > 0, 'At least two acknowledged visits for global history');
  await driver.key('ArrowLeft', 1, 'ArrowLeft'); await driver.until(`(async()=>{const m=await window.qa.metrics();return m.workviews.historyIndex===${before - 1}})()`);
  await driver.key('ArrowRight', 1, 'ArrowRight'); await driver.until(`(async()=>{const m=await window.qa.metrics();return m.workviews.historyIndex===${before}})()`);
  await driver.until("!!document.querySelector('[data-testid=windows-consistency]')"); await ui.closeDialogs();
  await ui.navigate({ kind: 'work', projectId: project.id, itemId: item.id, tab: 'brief' }, item.title); await driver.until("!!document.querySelector('#wmc-tab-context')");
  await driver.key('P', 2, 'KeyP'); await driver.until("!!document.querySelector('[data-testid=windows-chat-search]')"); assert.equal(await driver.evaluate("!!document.querySelector('[data-testid=windows-work-navigator]')"), false, 'Ctrl+P remains conversation search'); await driver.key('Escape');
  await driver.click('#wmc-tab-context'); await driver.until("!!document.querySelector('.wc-toolbar')");
  report.checks.push('Unified command exact navigation, empty search, portfolio, attention and real evidence search', 'Connected project tools fit the available content width', 'Global Alt history uses the same durable workviews pointer and Ctrl+P keeps chat search');
  return { project, item, ui };
}

async function draftGuardJourney(context) {
  const { driver, input, button, screenshot, report } = context, ui = controls(context), metrics = await driver.evaluate('window.qa.metrics()'), project = metrics.workbench.projects[0], first = metrics.workbench.items.find(item => item.title === '交付 Windows 桌面工作区'), other = metrics.workbench.items.find(item => item.id !== first.id);
  await driver.click('#wmc-tab-brief'); await input('.wmc-brief-editor textarea', first.brief + '\nQA_UNSAVED_ORIGINAL');
  const history = await driver.evaluate('(async()=>{const m=await window.qa.metrics();return m.workviews.history.map(v=>v.id)})()');
  await ui.choose({ kind: 'work', projectId: project.id, itemId: other.id, tab: 'brief' }, other.title);
  await driver.until("[...document.querySelectorAll('dialog[open] h2')].some(e=>e.textContent==='这个目标还有未保存的修改')");
  await screenshot('navigation-draft-guard'); await button('.wmc-modal', '继续编辑');
  await driver.until("!!document.querySelector('[data-testid=work-navigator-query]')&&!document.querySelector('[data-testid=work-navigator-query]').disabled");
  await driver.key('Escape'); await driver.until("!document.querySelector('dialog[open]')");
  assert.equal(await driver.evaluate("document.querySelector('.wmc-brief-editor textarea').value.includes('QA_UNSAVED_ORIGINAL')"), true);
  assert.deepEqual(await driver.evaluate('(async()=>{const m=await window.qa.metrics();return m.workviews.history.map(v=>v.id)})()'), history, 'Cancelled navigation never records a successful visit');
  await ui.choose({ kind: 'work', projectId: project.id, itemId: other.id, tab: 'brief' }, other.title); await button('.wmc-modal', '保留草稿并切换');
  await driver.until(`document.querySelector('[data-testid=mission-work-detail]')?.getAttribute('aria-label')===${quote(other.title)}&&!document.querySelector('[data-testid=windows-work-navigator]')`);
  await ui.navigate({ kind: 'work', projectId: project.id, itemId: first.id, tab: 'brief' }, first.title);
  assert.equal(await driver.evaluate("document.querySelector('.wmc-brief-editor textarea').value.includes('QA_UNSAVED_ORIGINAL')"), true, 'Returning restores the original goal draft');
  await driver.key(',', 2, 'Comma'); await button('.wmc-modal', '继续编辑'); await driver.until("!document.querySelector('dialog[open]')");
  assert.equal(await driver.evaluate("!!document.querySelector('[data-testid=mission-work-detail]')"), true, 'Global settings exit honors the same draft guard');
  await button('.wmc-work-actions', '撤销本地修改'); await button('.wmc-modal', '确认撤销本地修改'); await driver.until("!document.querySelector('.wmc-unsaved')");
  await driver.click('#wmc-tab-context'); await driver.until("!!document.querySelector('.wc-toolbar')");
  report.checks.push('Cancelled exact navigation and global settings exit preserve the original unsaved goal', 'Explicit keep-draft navigation restores the original editor without recording cancelled visits');
}

async function continuityJourney(context, project, item) {
  const { driver, input, button, screenshot, report } = context, ui = controls(context);
  const labelInput = async (scope, label, value) => {
    const token = 'qa-' + Math.random().toString(16).slice(2);
    await driver.evaluate(`(()=>{const label=[...document.querySelectorAll(${quote(scope + ' label')})].find(e=>e.textContent.trim().startsWith(${quote(label)}));const e=label?.querySelector('input,textarea,select');if(!e)throw Error('Label input missing: '+${quote(label)});e.setAttribute('data-qa-control',${quote(token)})})()`);
    await input(`[data-qa-control=${quote(token)}]`, value);
  };
  await ui.closeDialogs(); await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'decisions' }, 'decisions');
  await driver.click('[data-testid=decision-create]'); await input('[data-testid=decision-title]', 'QA evidence format decision'); await input('[data-testid=decision-question]', 'Which reviewed output should be preserved?');
  await input('.wct-option:nth-of-type(1) header input', 'Keep plain text'); await input('.wct-option:nth-of-type(2) header input', 'Reformat as HTML');
  await labelInput('.wct-modal', '决策状态', 'decided'); const choice = await driver.evaluate("document.querySelector('[data-testid=decision-choice] option:nth-child(2)').value"); await input('[data-testid=decision-choice]', choice); await labelInput('.wct-modal', '选择理由', 'The accepted text file already has a verified fingerprint.');
  await driver.evaluate(`(()=>{const label=[...document.querySelectorAll('.wct-modal section.wct-source-picker label')].find(e=>e.textContent.includes(${quote(item.title)}));if(!label)throw Error('Affected work missing');label.querySelector('input').click()})()`);
  await driver.click('[data-testid=decision-save]'); await driver.until("!document.querySelector('[data-testid=decision-save]')&&!!document.querySelector('[data-testid=decision-detail] h3')");
  let state = await driver.evaluate('window.qa.metrics()'), decision = state.continuity.decisions.find(value => value.content.title === 'QA evidence format decision'); assert(decision); assert.deepEqual(decision.content.affectedItemIds, [item.id]);
  await driver.click('[data-testid=decision-source]'); await driver.until("!!document.querySelector('[data-testid=decision-publish]')"); await screenshot('decision-source-preview'); const packIds = [...state.workbench.items.find(value => value.id === item.id).contextPackIds];
  await driver.click('[data-testid=decision-publish]'); await driver.until("!document.querySelector('[data-testid=decision-publish]')");
  state = await driver.evaluate('window.qa.metrics()'); assert.equal(state.continuity.publications.filter(value => value.state === 'published').length, 1); assert.deepEqual(state.workbench.items.find(value => value.id === item.id).contextPackIds, packIds, 'Publishing a candidate never silently attaches it to the goal');
  await screenshot('decision-published'); await ui.tool('handoffs'); await driver.click('[data-testid=handoff-create]'); await input('[data-testid=handoff-goal]', item.id);
  await driver.click('.wct-modal details.wct-source-picker summary'); await driver.evaluate("(()=>{const row=[...document.querySelectorAll('.wct-modal details.wct-source-picker label')].find(e=>e.textContent.includes('QA evidence format decision'));if(!row)throw Error('Decision source missing');row.querySelector('input').click()})()");
  await labelInput('.wct-modal', '交接标题', 'QA resume the reviewed delivery'); await labelInput('.wct-modal', '目前完成到哪里', 'The goal is accepted. Its output is sealed and reviewed.'); await labelInput('.wct-modal', '接下来要做什么', 'Check the saved delivery record\nPreserve the explicit format decision');
  await driver.click('[data-testid=handoff-preview]'); await driver.until("!document.querySelector('[data-testid=handoff-save]').disabled"); await screenshot('handoff-preview'); await driver.click('[data-testid=handoff-save]'); await driver.until("!document.querySelector('[data-testid=handoff-save]')&&!!document.querySelector('[data-testid=handoff-detail] h3')");
  state = await driver.evaluate('window.qa.metrics()'); const handoff = state.continuity.handoffs.find(value => value.title === 'QA resume the reviewed delivery'); assert(handoff); assert.deepEqual(handoff.frame.selection.decisionIds, [decision.id]);
  await ui.closeDialogs(); await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'handoffs', recordId: handoff.id }, handoff.title); await driver.until(`document.querySelector('[data-handoff-id=${quote(handoff.id)}]')?.getAttribute('aria-pressed')==='true'`);
  await driver.click('[data-testid=handoff-check]'); await driver.until("!!document.querySelector('[data-testid=handoff-resume]')"); await labelInput('.wct-modal', '接回说明', 'Checked the actual accepted run and its unchanged source identity.'); await driver.click('.wct-modal label.wct-check input'); await screenshot('handoff-resume-check'); await driver.click('[data-testid=handoff-resume]'); await driver.until(`document.querySelector('[data-testid=mission-work-detail]')?.getAttribute('aria-label')===${quote(item.title)}&&!document.querySelector('[data-testid=mission-project-tools]')`);
  const before = state.jobs.map(job => ({ id: job.id, state: job.state })); state = await driver.evaluate('window.qa.metrics()'); assert.deepEqual(state.jobs.map(job => ({ id: job.id, state: job.state })), before, 'Acknowledging a handoff never resumes or restarts execution');
  await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'decisions', recordId: decision.id }, decision.content.title); await driver.until(`document.querySelector('[data-decision-id=${quote(decision.id)}]')?.getAttribute('aria-pressed')==='true'`); await screenshot('decision-exact-location');
  const sourceNote = state.context.notes.find(note => note.sources.some(source => source.kind === 'decision' || source.title === decision.content.title));
  await ui.closeDialogs();
  const sharedNote = state.context.notes.find(note => !note.workId); if (sharedNote) { await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'knowledge', recordId: sharedNote.id, recordKind: 'note' }, sharedNote.title); await driver.until(`!!document.querySelector('[data-navigation-record=${quote(sharedNote.id)}]')`); await screenshot('knowledge-exact-location'); await ui.closeDialogs(); }
  report.checks.push('A decision preserves alternatives, rationale and explicit affected goals; publication creates only a selectable knowledge candidate', 'A handoff captures selected actual decisions and requires a fresh comparison before acknowledging and opening the exact goal', 'Exact handoff, decision and knowledge navigation waits for record identity selection without changing task state');
}

async function durableDeliveryJourney(context, workId, runId) {
  const { driver, input, button, screenshot, report } = context, ui = controls(context), metrics = await driver.evaluate('window.qa.metrics()'), item = metrics.workbench.items.find(item => item.id === workId), project = metrics.workbench.projects.find(project => project.id === item.projectId);
  await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'deliveries' }, 'deliveries'); await driver.until("!!document.querySelector('[data-testid=delivery-work-select]')&&!document.querySelector('[data-testid=delivery-work-select]').disabled");
  await input('[data-testid=delivery-work-select]', workId); await input('.goal-delivery-create input', 'QA accepted delivery'); await driver.click('[data-testid=delivery-capture-preview]'); await driver.until("!!document.querySelector('[data-testid=delivery-capture-preview-panel]')");
  assert.equal(await driver.evaluate("document.querySelector('[data-testid=delivery-capture-preview-panel]').textContent.includes('qa-result.txt')"), true, 'Archive previews the actual accepted output path'); await screenshot('delivery-preview');
  await driver.click('[data-testid=delivery-capture-confirm]'); await driver.until("!!document.querySelector('.goal-delivery-selected [data-status=ready]')");
  const delivery = await driver.evaluate("(async()=>{const v=await window.relay.command('windows.deliveries.read');return v.entries.find(e=>e.title==='QA accepted delivery')})()"); assert.equal(delivery.status, 'ready'); assert(delivery.manifestSha256 && delivery.totalBytes > 0);
  await driver.click('[data-testid=delivery-export-preview]'); await driver.until("!!document.querySelector('[data-testid=delivery-export-review]')"); await driver.click('[data-testid=delivery-export-confirm]'); await driver.until("!document.querySelector('[data-testid=delivery-export-review]')"); await screenshot('delivery-sealed');
  await button('.goal-delivery-actions', '基于此版本准备返工'); await driver.until("!!document.querySelector('.goal-delivery-rework textarea')"); await button('.goal-delivery-rework', '将来源带入返工草稿'); await driver.until("!!document.querySelector('[data-testid=work-rework-preview]')");
  await driver.click('[data-testid=work-rework-preview]'); await driver.until("!!document.querySelector('[data-testid=work-action-preview]')"); assert.equal(await driver.evaluate("document.querySelector('[data-testid=work-action-apply]').disabled"), false, 'A checked accepted delivery can reach a real rework plan preview'); await screenshot('delivery-rework-preview'); await ui.closeDialogs();
  assert.equal((await driver.evaluate('window.qa.metrics()')).jobs.length, metrics.jobs.length);
  await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'milestones' }, 'milestones'); await driver.until("!!document.querySelector('.milestone-editor input')&&!document.querySelector('.milestone-editor input').disabled");
  await input('.milestone-editor input', 'QA reviewed milestone'); await input('.milestone-fields textarea', 'A release explicitly pins the accepted delivery file.');
  const targetIndex = await driver.evaluate(`(()=>{const rows=[...document.querySelectorAll('.milestone-target')];return rows.findIndex(e=>e.textContent.includes(${quote(item.title)}))})()`); assert(targetIndex >= 0);
  await driver.click(`.milestone-target:nth-of-type(${targetIndex + 1}) input[type=checkbox]`);
  await input(`.milestone-target:nth-of-type(${targetIndex + 1}) select`, delivery.id); await driver.click('[data-testid=milestone-save]'); await driver.until("!document.querySelector('[data-testid=milestone-check]').disabled");
  await driver.click('[data-testid=milestone-check]'); await driver.until("!!document.querySelector('[data-testid=milestone-readiness]')"); await driver.click('[data-testid=milestone-preview]'); await driver.until("!!document.querySelector('[data-testid=milestone-seal-preview]')"); await screenshot('milestone-preview'); await driver.click('[data-testid=milestone-seal-confirm]'); await driver.until("!document.querySelector('[data-testid=milestone-seal-preview]')");
  const milestone = await driver.evaluate(`(async()=>{const v=await window.relay.command('windows.milestones.read',{projectId:${quote(project.id)}});return v.packages.entries.find(e=>e.title.includes('QA reviewed milestone'))})()`); assert.equal(milestone.status, 'ready');
  await feedbackJourney(context, project, item, delivery);
  await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'health' }, 'health');
  await ui.tool('health'); await driver.click('[data-testid=consistency-scan]'); await driver.until("!!document.querySelector('.wco-summary')"); await screenshot('consistency-scan');
  await continuityJourney(context, project, item);
  await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'migration' }, 'migration'); await driver.until("!!document.querySelector('[data-testid=windows-migration]')");
  await input('.windows-migration .migration-layout>aside>section:first-child input', 'QA project migration'); await driver.click('[data-testid=migration-backup-preview]'); await driver.until("!!document.querySelector('[data-testid=migration-backup-confirm]')"); await screenshot('migration-preview'); await driver.click('[data-testid=migration-backup-confirm]'); await driver.until("!!document.querySelector('.migration-package-detail')");
  await screenshot('migration-sealed');
  await driver.click('[data-testid=package-export-preview]'); await driver.until("!!document.querySelector('[data-testid=package-export-review]')"); await driver.click('[data-testid=package-export-confirm]'); await driver.until("!document.querySelector('[data-testid=package-export-review]')");
  const exported = await driver.evaluate("(async()=>{const v=await window.relay.command('windows.migration.read');return v.packages.exports.find(value=>value.state==='ready')})()"); assert(exported?.sha256 && exported.destination);
  await storageJourney(context, project); await ui.closeDialogs();
  await ui.navigate({ kind: 'job', jobId: metrics.jobs[0].id }, metrics.jobs[0].title); await driver.until("!!document.querySelector('.agent-main')");
  assert.equal(await driver.evaluate("localStorage.getItem('relay.lastChat')"), metrics.jobs[0].id, 'Job navigation waits for the exact selected conversation');
  await ui.navigate({ kind: 'work', projectId: project.id, itemId: workId, runId, tab: 'runs' }, item.title); await driver.until("!!document.querySelector('[data-testid=mission-execution]')");
  const after = await driver.evaluate('window.qa.metrics()'); assert.equal(after.jobs.length, metrics.jobs.length); assert.equal(after.modelRequests, 0);
  report.checks.push('Accepted actual file is sealed and exported through delivery controls', 'Milestone explicitly pins a sealed delivery and is independently sealed', 'Real consistency scan and project backup preserve the accepted source records', 'Exact session navigation commits chat selection and never starts additional jobs');
  return exported;
}

async function storageJourney(context, project) {
  const { driver, screenshot, report, profile } = context, ui = controls(context), state = await driver.evaluate('window.qa.metrics()');
  assert(path.resolve(state.dataRoot).startsWith(profile + path.sep));
  const relative = `windows-project-backups/staging/${randomUUID()}`, directory = path.join(state.dataRoot, relative), content = 'QA recoverable orphan bytes: must survive quarantine and undo.\n';
  await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, 'source.txt'), content, { flag: 'wx' });
  const aged = new Date(Date.now() - 172800000); await fs.utimes(path.join(directory, 'source.txt'), aged, aged); await fs.utimes(directory, aged, aged);
  await ui.tool('retention'); await driver.until("!!document.querySelector('[data-testid=storage-scan]')&&!document.querySelector('[data-testid=storage-scan]').disabled"); await driver.click('[data-testid=storage-scan]'); await driver.until("!!document.querySelector('.storage-candidates input[type=checkbox]')");
  assert.equal(await driver.evaluate(`document.querySelector('.storage-candidates').textContent.includes(${quote(relative)})`), true);
  await driver.click('.storage-candidates input[type=checkbox]'); await driver.click('[data-testid=storage-preview]'); await driver.until("!!document.querySelector('[data-testid=storage-quarantine-review]')"); await screenshot('storage-quarantine-preview');
  await driver.click('[data-testid=storage-quarantine-confirm]'); await driver.until("!!document.querySelector('[data-testid=storage-undo]')&&!document.querySelector('[data-testid=storage-undo]').disabled");
  let view = await driver.evaluate("window.relay.command('windows.storage.read')"); const receipt = view.receipts.find(row => row.objects.some(value => value.path === relative)); assert.equal(receipt.state, 'quarantined'); await assert.rejects(fs.stat(directory), { code: 'ENOENT' });
  const held = path.join(state.dataRoot, 'windows-storage/quarantine', receipt.id, receipt.objects[0].id, 'payload/source.txt'); assert.equal(await fs.readFile(held, 'utf8'), content); await screenshot('storage-quarantined');
  await driver.click('[data-testid=storage-undo]'); await driver.until("!document.querySelector('[data-testid=storage-undo]')"); view = await driver.evaluate("window.relay.command('windows.storage.read')"); assert.equal(view.receipts.find(row => row.id === receipt.id).state, 'restored'); assert.equal(await fs.readFile(path.join(directory, 'source.txt'), 'utf8'), content); await screenshot('storage-restored');
  const after = await driver.evaluate('window.qa.metrics()'); assert.equal(after.workbench.projects.find(value => value.id === project.id).id, project.id); assert.equal(after.jobs.length, state.jobs.length);
  report.checks.push('Real 48-hour-old unreferenced private staging bytes are scanned, previewed, quarantined and restored exactly through the UI');
}

async function feedbackJourney(context, project, item, delivery) {
  const { driver, input, screenshot, report, profile, rendererFile } = context, ui = controls(context);
  await ui.closeDialogs(); await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'reviews' }, 'reviews'); await driver.until("!!document.querySelector('[data-testid=feedback-create]')&&!document.querySelector('[data-testid=feedback-create]').disabled");
  await driver.click('[data-testid=feedback-create]'); await input('[data-testid=feedback-request-form] select', delivery.id); await input('[data-testid=feedback-request-form] input', 'QA external delivery review'); await input('[data-testid=feedback-request-form] textarea', 'Is the accepted artifact ready for the next handoff?');
  await driver.click('[data-testid=feedback-request-form] button[type=submit]'); await driver.until("!!document.querySelector('[data-testid=feedback-request-preview]')"); await screenshot('feedback-request-preview'); await driver.click('[data-testid=feedback-capture]'); await driver.until("!document.querySelector('[data-testid=feedback-request-form]')&&!!document.querySelector('[data-testid=feedback-request-summary]')");
  let metrics = await driver.evaluate('window.qa.metrics()'), entry = metrics.feedback.packages.entries.find(value => value.title === 'QA external delivery review'); assert.equal(entry.status, 'ready');
  await driver.click('[data-testid=package-export-preview]'); await driver.until("!!document.querySelector('[data-testid=package-export-review]')"); await driver.evaluate('window.qa.cancelFeedbackExport()'); await driver.click('[data-testid=package-export-confirm]');
  await driver.until("!document.querySelector('[data-testid=feedback-pending]')&&!document.querySelector('[data-testid=package-export-confirm]').disabled&&document.querySelector('.wf-notice')?.textContent.includes('取消')"); assert.equal((await driver.evaluate('window.qa.metrics()')).feedback.packages.exports.length, 0, 'Native-save cancellation must not create a package export receipt');
  await driver.click('[data-testid=package-export-confirm]'); await driver.until("!document.querySelector('[data-testid=package-export-review]')");
  const offline = path.join(metrics.dataRoot, 'windows-external-reviews/versions', entry.id, 'review/review.html'); assert(path.resolve(offline).startsWith(profile + path.sep)); await fs.stat(offline);
  await driver.call('Page.navigate', { url: pathToFileURL(offline).toString() }); await driver.until("!!document.querySelector('#feedback [name=comment]')");
  assert.equal(await driver.evaluate("document.querySelector('meta[http-equiv=Content-Security-Policy]').content.includes(\"connect-src 'none'\")"), true, 'The actual offline form prohibits network connections');
  await input('#reviewer', 'QA reviewer (self-declared)'); await input('#feedback [name=verdict]', 'request-changes'); await input('#feedback [name=comment]', 'Add a reviewed handoff note before a future release; preserve the original accepted artifact.'); await screenshot('feedback-offline-form');
  await driver.click('#feedback button[type=submit]'); await driver.until("document.querySelector('#status').dataset.error==='false'");
  const deadline = Date.now() + 10000; let download;
  while (Date.now() < deadline) { const names = await fs.readdir(path.join(profile, 'downloads')); download = names.find(name => /^feedback-[a-f0-9-]{36}\.json$/.test(name)); if (download) break; await new Promise(resolve => setTimeout(resolve, 100)); }
  assert(download, 'The real offline form must download its feedback JSON'); const feedbackFile = path.join(profile, 'downloads', download), text = await fs.readFile(feedbackFile, 'utf8'), document = JSON.parse(text); assert.equal(document.reviewer, 'QA reviewer (self-declared)'); assert.equal(document.entries.length, 1); assert.equal(document.deliveryId, delivery.id);
  await driver.call('Page.navigate', { url: pathToFileURL(rendererFile).toString() }); await driver.until("!!document.querySelector('[data-testid=windows-home-button]')"); await driver.click('[data-testid=windows-home-button]'); await driver.until("!!document.querySelector('[data-testid=windows-mission-control]')");
  await driver.evaluate(`window.qa.selectFeedback(${quote(feedbackFile)})`); await ui.navigate({ kind: 'projectTool', projectId: project.id, tab: 'reviews' }, 'reviews'); await driver.until("!!document.querySelector('.wf-records button')"); await driver.click('.wf-records button'); await driver.until("!!document.querySelector('[data-testid=feedback-import-preview]')&&!document.querySelector('[data-testid=feedback-import-preview]').disabled"); await driver.click('[data-testid=feedback-import-preview]'); await driver.until("!!document.querySelector('[data-testid=feedback-intake]')"); await screenshot('feedback-intake');
  await driver.click('[data-testid=feedback-import-confirm]'); await driver.until("!!document.querySelector('[data-testid=feedback-decide-open]')&&!document.querySelector('[data-testid=feedback-intake]')");
  await driver.evaluate('window.qa.failFeedbackDetail()'); await driver.click('.wf-records button'); await driver.until("!!document.querySelector('.wf-work-area .wf-warning')&&document.querySelector('[data-testid=windows-feedback]').getAttribute('aria-busy')==='false'");
  assert.equal(await driver.evaluate("document.querySelector('.wf-records button').getAttribute('aria-pressed')"), 'true', 'A source read failure keeps the selected original response');
  assert.equal(await driver.evaluate("[...document.querySelectorAll('.wf-work-area button')].some(e=>e.textContent.trim()==='复制原始反馈文件')"), true); assert.equal(await driver.evaluate("[...document.querySelectorAll('.wf-work-area button')].some(e=>e.textContent.trim()==='导出反馈与决定'&&!e.disabled)"), true);
  await context.button('.wf-work-area', '重读原审阅来源'); await driver.until("!!document.querySelector('[data-testid=feedback-decide-open]')");
  await driver.click('[data-testid=feedback-decide-open]'); await input('[data-testid=feedback-decision-form] select', 'adopt'); await input('[data-testid=feedback-decision-form] textarea', 'Accepted as the next explicit rework request; this does not change current acceptance.'); await driver.click('[data-testid=feedback-decision-save]'); await driver.until("!document.querySelector('[data-testid=feedback-decision-form]')"); await screenshot('feedback-decided');
  metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.feedback.responses.length, 1); assert.equal(metrics.feedback.decisions.length, 1); assert.equal(metrics.workbench.runViews.find(value => value.itemId === item.id)?.state, 'accepted'); const original = metrics.workbench.items.find(value => value.id === item.id);
  await driver.click('[data-testid=feedback-rework-open]'); await driver.click('.wf-rework-option input'); await driver.click('[data-testid=feedback-rework-select] button[type=submit]'); await driver.until("!!document.querySelector('[data-testid=work-rework-preview]')"); assert.equal(await driver.evaluate("document.querySelector('.wwa-dialog textarea').value.includes('Add a reviewed handoff note')"), true); await screenshot('feedback-rework-handoff'); await ui.closeDialogs();
  let after = await driver.evaluate('window.qa.metrics()'); assert.deepEqual(after.workbench.items.find(value => value.id === item.id), original, 'Opening explicit rework must not mutate the accepted goal'); assert.equal(after.jobs.length, metrics.jobs.length);
  await driver.click('[data-testid=work-actions-open]'); await driver.until("!!document.querySelector('[data-testid=work-rework-preview]')"); await driver.click('[data-testid=work-rework-preview]'); await driver.until("!!document.querySelector('[data-testid=work-action-preview]')"); assert.equal(await driver.evaluate("document.querySelector('[data-testid=work-action-apply]').disabled"), false); await screenshot('feedback-rework-plan');
  await driver.click('[data-testid=work-action-apply]'); await driver.until(`(async()=>{const m=await window.qa.metrics();return m.workbench.items.find(value=>value.id===${quote(item.id)}).revision>${original.revision}})()`); await driver.until("!document.querySelector('[data-testid=work-action-preview]')"); await ui.closeDialogs();
  after = await driver.evaluate('window.qa.metrics()'); const revised = after.workbench.items.find(value => value.id === item.id); assert.equal(revised.revision, original.revision + 1); assert.deepEqual(revised.runs, original.runs, 'The accepted original run remains immutable'); assert.deepEqual(revised.reviews, original.reviews, 'The original acceptance record remains intact'); assert.equal(after.jobs.length, metrics.jobs.length); assert.equal(after.syntheticWorkers, metrics.syntheticWorkers); await screenshot('feedback-rework-saved');
  report.checks.push('An actual sealed review HTML form downloads offline JSON under its own CSP; bounded import preserves that original file and exact delivery source', 'A native-save cancellation reply leaves no pending export, and a simulated detail-read failure retains the selected raw response and export path until explicit retry', 'A feedback decision remains separate from acceptance; explicitly adopted changes are source-checked, previewed, and confirmed as one new plan revision while preserving the accepted run and never preparing or starting jobs');
}

async function freshRestoreJourney(context) {
  const { driver, input, button, screenshot, report } = context;
  await driver.click('[data-testid=windows-home-button]'); await driver.until("!!document.querySelector('[data-testid=mission-restore-project]')");
  let metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.workbench.projects.length, 0); assert.equal(metrics.workbench.items.length, 0); assert.equal(metrics.jobs.length, 0); await screenshot('fresh-empty-workspace');
  await driver.click('[data-testid=mission-restore-project]'); await driver.until("document.querySelector('[data-testid=migration-restore-tab]')?.getAttribute('aria-pressed')==='true'");
  await input('.migration-layout>aside>section:first-child label:first-of-type input', 'QA restored on a fresh install'); await button('.windows-migration', '选择本地目录'); await driver.until("!!document.querySelector('.migration-layout>aside>section:first-child label:nth-of-type(2) input').value");
  await driver.click('[data-testid=migration-import-inspect]'); await driver.until("!!document.querySelector('[data-testid=migration-import-review]')"); assert.equal(await driver.evaluate("document.querySelector('[data-testid=migration-restore-confirm]').disabled"), false); await screenshot('fresh-restore-preview');
  metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.workbench.projects.length, 0, 'Inspecting the ZIP must not create a placeholder project');
  await driver.click('[data-testid=migration-restore-confirm]'); await driver.until("!!document.querySelector('[data-testid=migration-retained-history]')");
  const imported = await driver.evaluate("(async()=>{const view=await window.relay.command('windows.migration.read');return view.imports.find(value=>value.state==='ready')})()"); assert(imported); metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.workbench.projects.length, 1); assert.equal(metrics.workbench.items.length, 3); assert(metrics.workbench.items.every(value => value.runs.length === 0 && value.reviews.length === 0), 'Restored historical acceptance does not accept new work'); assert.equal(metrics.jobs.length, 0); assert.equal(metrics.syntheticWorkers, 0); await screenshot('fresh-restored-history');
  await button('.migration-import-history', '打开恢复后的项目'); await driver.until(`!document.querySelector('.wm-project-restore')&&document.querySelector('.wmc-project-choice select')?.value===${quote(imported.projectId)}`); await screenshot('fresh-restored-workspace');
  await driver.evaluate('window.qa.restart()'); await driver.call('Page.reload'); await driver.until("!!document.querySelector('[data-testid=windows-home-button]')"); await driver.click('[data-testid=windows-home-button]'); await driver.until(`document.querySelector('.wmc-project-choice select')?.value===${quote(imported.projectId)}`); metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.workbench.projects.length, 1); assert.equal(metrics.workbench.items.length, 3); assert.equal(metrics.jobs.length, 0);
  report.checks.push('A zero-project installation reaches offline restore directly, inspects the exact prior UI-exported ZIP without creating a project, and explicitly restores stable draft goals with retained source history', 'The restored project opens only after acknowledged navigation and survives durable service plus renderer restart without starting tasks');
}

module.exports = { navigationSmoke, draftGuardJourney, durableDeliveryJourney, freshRestoreJourney, controls };
