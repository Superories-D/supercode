import { createHash, randomUUID } from "node:crypto";
import { translate } from "../shared/locale";
import { feedbackPayloadSchema, type FeedbackPayload } from "../shared/windows-feedback";

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const safeJson = (value: unknown) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, value => `\\u${value.charCodeAt(0).toString(16).padStart(4, "0")}`);
const cspHash = (value: string) => createHash("sha256").update(value).digest("base64");

/** A self-contained form. Authored content is always data, never executable
 * markup. File links require an explicit click; no remote resources are used. */
export function feedbackReviewDocument(input: FeedbackPayload) {
  const payload = feedbackPayloadSchema.parse(input), t = (source: string) => translate(source, payload.language);
  const labels = {
    overall: t("整体交付"), criterion: t("验收条件"), artifact: t("交付文件"), question: t("审阅问题"),
    target: t("反馈对象"), verdict: t("审阅意见"), accept: t("认可"), changes: t("请求修改"), ask: t("需要说明"),
    comment: t("具体意见与依据"), remove: t("移除此条"), added: t("已添加反馈条目。"),
    required: t("请填写审阅人姓名，并为每条反馈写明具体意见。"), limit: t("一次反馈最多包含 100 条意见。"), bytes: t("反馈正文超过 2 MiB，请减少条目或精简意见后再下载。"),
    saved: t("反馈文件已生成。请将下载的 JSON 文件交回项目负责人。"), unavailable: t("浏览器无法生成安全随机标识，请使用支持 Web Crypto 的浏览器打开此离线文件。"),
    local: t("内容仅保留在当前页面；关闭页面前请下载反馈文件。"), unsaved: t("当前页面仍有尚未下载的反馈。"),
  };
  const style = `:root{color-scheme:light dark;font-family:Segoe UI,system-ui,sans-serif;background:#f2f5fa;color:#17253a}*{box-sizing:border-box}body{margin:0}main{max-width:1000px;margin:auto;padding:40px 24px 64px}header{padding:28px;border-radius:18px;background:#172e50;color:#fff}h1{margin:8px 0 16px;font-size:30px;overflow-wrap:anywhere}h2{font-size:20px;margin-top:0}p{line-height:1.65}small,.muted{color:#586a80;font-size:13px}header small{color:#c7d6ec}.card{margin-top:20px;padding:24px;background:#fff;border:1px solid #d8e0eb;border-radius:14px}.identity{font-family:Consolas,monospace;font-size:12px;overflow-wrap:anywhere;line-height:1.7}.brief{white-space:pre-wrap;overflow-wrap:anywhere}ul{padding-left:22px}li{margin:14px 0;overflow-wrap:anywhere}a{color:#165aba}label{display:block;font-weight:600;margin:12px 0 6px}input,select,textarea,button{font:inherit}input,select,textarea{width:100%;padding:10px 12px;border:1px solid #9eacc0;border-radius:8px;background:#fff;color:#17253a}textarea{resize:vertical;min-height:100px}button{padding:10px 16px;border:1px solid #9eacc0;border-radius:8px;cursor:pointer;background:#fff;color:#17253a}button.primary{background:#215fbd;color:#fff;border-color:#215fbd}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,a:focus-visible{outline:3px solid #d68b14;outline-offset:3px}.actions{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-top:16px}.entry{padding:18px;margin-top:16px;border:1px solid #c4d1e2;border-radius:10px}.entry-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.columns{display:grid;grid-template-columns:2fr 1fr;gap:16px}#status{min-height:24px;white-space:pre-wrap}#status[data-error=true]{color:#a31629}@media(max-width:650px){main{padding:16px 12px 32px}.card,header{padding:18px}.columns{grid-template-columns:1fr}h1{font-size:24px}}@media(prefers-color-scheme:dark){:root{background:#111a27;color:#e4edf9}.card{background:#192537;border-color:#3d506b}input,select,textarea,button{background:#152034;color:#e4edf9;border-color:#657b99}.muted,small{color:#adc0d8}a{color:#91bbff}.entry{border-color:#50647f}#status[data-error=true]{color:#ff9cab}}@media(forced-colors:active){header,.card,.entry,button{border:1px solid CanvasText}}`;
  const script = `"use strict";
const request=${safeJson(payload)}, labels=${safeJson(labels)};
const entries=document.getElementById("entries"), status=document.getElementById("status"), form=document.getElementById("feedback");
let dirty=false;
const uuid=()=>{if(!globalThis.crypto||!crypto.getRandomValues)throw Error(labels.unavailable);const a=crypto.getRandomValues(new Uint8Array(16));a[6]=(a[6]&15)|64;a[8]=(a[8]&63)|128;return Array.from(a,(v,i)=>([4,6,8,10].includes(i)?"-":"")+v.toString(16).padStart(2,"0")).join("");};
const targets=[{label:labels.overall,target:{kind:"overall"}},...request.criteria.map(row=>({label:labels.criterion+" · "+(row.stepTitle?row.stepTitle+" / ":"")+row.text,target:{kind:"criterion",id:row.id}})),...request.artifacts.map(row=>({label:labels.artifact+" · "+row.relative,target:{kind:"artifact",path:row.path}})),...request.questions.map(row=>({label:labels.question+" · "+row.text,target:{kind:"question",id:row.id}}))];
const node=(tag,text,attributes={})=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;for(const [key,value]of Object.entries(attributes))el.setAttribute(key,value);return el;};
const announce=(text,error=false)=>{status.textContent=text;status.dataset.error=String(error);};
function addEntry(){if(entries.children.length>=100){announce(labels.limit,true);return;}let identity;try{identity=uuid();}catch(error){announce(error.message,true);return;}const row=node("fieldset",undefined,{class:"entry","data-entry-id":identity}),legend=node("legend",String(entries.children.length+1)),columns=node("div",undefined,{class:"columns"}),targetCell=node("div"),verdictCell=node("div"),target=node("select",undefined,{id:"target-"+identity,name:"target"}),verdict=node("select",undefined,{id:"verdict-"+identity,name:"verdict"});
targets.forEach((value,index)=>target.append(node("option",value.label,{value:String(index)})));[["request-changes",labels.changes],["accept",labels.accept],["question",labels.ask]].forEach(([value,label])=>verdict.append(node("option",label,{value})));
targetCell.append(node("label",labels.target,{for:target.id}),target);verdictCell.append(node("label",labels.verdict,{for:verdict.id}),verdict);columns.append(targetCell,verdictCell);
const comment=node("textarea",undefined,{id:"comment-"+identity,name:"comment",maxlength:"8000",required:"",rows:"4"}),remove=node("button",labels.remove,{type:"button"});remove.addEventListener("click",()=>{row.remove();dirty=true;Array.from(entries.children).forEach((row,index)=>{row.querySelector("legend").textContent=String(index+1);});});
row.append(legend,columns,node("label",labels.comment,{for:comment.id}),comment,node("div",undefined,{class:"actions"}));row.lastChild.append(remove);entries.append(row);dirty=true;announce(labels.added);comment.focus();}
document.getElementById("add").addEventListener("click",addEntry);form.addEventListener("input",()=>{dirty=true;});form.addEventListener("change",()=>{dirty=true;});
form.addEventListener("submit",event=>{event.preventDefault();try{const reviewer=document.getElementById("reviewer").value.trim(),rows=Array.from(entries.children).map(row=>({id:row.dataset.entryId,target:targets[Number(row.querySelector('[name="target"]').value)].target,verdict:row.querySelector('[name="verdict"]').value,comment:row.querySelector('[name="comment"]').value.trim()}));if(!reviewer||reviewer.length>160||!rows.length||rows.some(row=>!row.comment||row.comment.length>8000)){announce(labels.required,true);return;}const documentValue={format:"codex-relay-review-feedback",version:1,id:uuid(),reviewId:request.id,requestFingerprint:request.fingerprint,deliveryId:request.delivery.id,deliveryManifestSha256:request.delivery.manifestSha256,reviewer,submittedAt:Date.now(),entries:rows};const content=JSON.stringify(documentValue,null,2)+"\\n",blob=new Blob([content],{type:"application/json;charset=utf-8"});if(blob.size>2*1024*1024){announce(labels.bytes,true);return;}const url=URL.createObjectURL(blob),link=node("a",undefined,{href:url,download:"feedback-"+documentValue.id+".json"});document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);dirty=false;announce(labels.saved);}catch(error){announce(error.message,true);}});
window.addEventListener("beforeunload",event=>{if(dirty){event.preventDefault();event.returnValue=labels.unsaved;}});
addEntry();dirty=false;announce(labels.local);
`;
  const artifacts = payload.artifacts.map(row => `<li><a href="../delivery/${row.path.split("/").map(encodeURIComponent).join("/")}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.relative)}</a><div class="identity">${row.bytes.toLocaleString("en-US")} bytes · SHA256 ${row.sha256}</div></li>`).join("");
  const criteria = payload.criteria.map(row => `<li>${row.stepTitle ? `<small>${escapeHtml(row.stepTitle)} · </small>` : ""}${escapeHtml(row.text)}<div class="identity">${row.id}</div></li>`).join("");
  const questions = payload.questions.map(row => `<li>${escapeHtml(row.text)}<div class="identity">${row.id}</div></li>`).join("");
  const csp = `default-src 'none'; script-src 'sha256-${cspHash(script)}'; style-src 'sha256-${cspHash(style)}'; connect-src 'none'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
  const html = `<!doctype html><html lang="${payload.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}"><title>${escapeHtml(payload.title)}</title><style>${style}</style></head><body><main>
<header><small>SUPERCODE · ${escapeHtml(t("离线交付审阅"))}</small><h1>${escapeHtml(payload.title)}</h1><p>${escapeHtml(t("请审阅这个固定交付版本，并将反馈文件交回项目负责人。"))}</p><div class="identity">${escapeHtml(payload.delivery.workTitle)}<br>${escapeHtml(t("交付版本"))}: ${payload.delivery.id}<br>SHA256: ${payload.delivery.manifestSha256}</div></header>
<section class="card"><h2>${escapeHtml(t("审阅范围"))}</h2><p class="brief">${escapeHtml(payload.brief)}</p><p class="muted">${escapeHtml(t("本页与文件均来自封存时的固定版本。审阅意见不会自动修改目标、启动任务或改变接受结论。"))}</p></section>
<section class="card"><h2>${escapeHtml(t("验收条件"))}</h2><ul>${criteria || `<li>${escapeHtml(t("该交付没有单独列出的验收条件。"))}</li>`}</ul></section>
<section class="card"><h2>${escapeHtml(t("交付文件"))}</h2><ul>${artifacts}</ul><p class="muted">${escapeHtml(t("文件链接会在明确点击后打开。请使用适合该文件格式的查看工具。"))}</p></section>
${questions ? `<section class="card"><h2>${escapeHtml(t("审阅问题"))}</h2><ul>${questions}</ul></section>` : ""}
<form id="feedback" class="card"><h2>${escapeHtml(t("填写反馈"))}</h2><p class="muted">${escapeHtml(t("审阅人姓名由填写者自行声明，并非经过身份认证的签名。"))}</p><label for="reviewer">${escapeHtml(t("审阅人姓名"))}</label><input id="reviewer" name="reviewer" maxlength="160" required autocomplete="name"><div id="entries"></div><div class="actions"><button id="add" type="button">${escapeHtml(t("添加反馈条目"))}</button><button type="submit" class="primary">${escapeHtml(t("下载反馈 JSON"))}</button></div><p id="status" role="status" aria-live="polite"></p><p class="muted">${escapeHtml(t("每次下载生成独立反馈编号。页面不联网，也不会自动发送任何内容。"))}</p></form>
<section class="card identity">${escapeHtml(t("审阅请求"))}: ${payload.id}<br>SHA256: ${payload.fingerprint}</section></main><script>${script}</script></body></html>`;
  const template = {
    format: "codex-relay-review-feedback", version: 1, id: randomUUID(),
    reviewId: payload.id, requestFingerprint: payload.fingerprint, deliveryId: payload.delivery.id,
    deliveryManifestSha256: payload.delivery.manifestSha256, reviewer: "", submittedAt: payload.createdAt,
    entries: [{ id: randomUUID(), target: { kind: "overall" }, verdict: "question", comment: "" }],
  };
  return { html, template: JSON.stringify(template, null, 2) + "\n" };
}
