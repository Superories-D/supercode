import React from "react";
import { FileCheck2, MessageSquareText, ShieldCheck } from "lucide-react";
import type { FeedbackDocument, FeedbackLocalSource, FeedbackPayload, FeedbackTarget, FeedbackResponse } from "../shared/windows-feedback";
import { t, useI18n, formatDate } from "./i18n";
import { feedbackMessage } from "./windows-feedback-messages";
import { CopyButton } from "./CopyButton";

export const feedbackVerdictLabels = { accept: "审阅者认为符合要求", "request-changes": "审阅者提出修改", question: "审阅者提出问题" };
export const feedbackDecisionLabels = { adopt: "采纳这条反馈", decline: "不采纳并保留理由", clarify: "需要进一步澄清" };
export const feedbackPackageLabels = { copying: "正在封存审阅包", ready: "固定审阅包已就绪", failed: "审阅包封存失败", interrupted: "审阅包封存已中断" };
export const feedbackTargetKindLabels = { overall: "整体成果", criterion: "验收条件", artifact: "固定产物", question: "审阅问题" };

export function FeedbackRawResponse({ response, children }: { response: FeedbackResponse; children?: React.ReactNode }) {
  useI18n();
  return <div className="wf-warning" data-testid="feedback-original-recovery"><p>{t("原反馈已保留，读取对应的固定审阅包后才能显示准确目标。")}</p><code>{response.id}</code><p>SHA256 <code>{response.rawSha256}</code></p><CopyButton text={response.rawText} label={t("复制原始反馈文件")}/>{children}<details><summary>{t("查看原始反馈 JSON")}</summary><pre className="wf-user-text">{response.rawText}</pre></details></div>;
}

export function feedbackTargetText(target: FeedbackTarget, payload: FeedbackPayload): string {
  if (target.kind === "overall") return payload.delivery.workTitle;
  if (target.kind === "artifact") return payload.artifacts.find(file => file.path === target.path)?.relative ?? target.path;
  if (target.kind === "question") return payload.questions.find(question => question.id === target.id)?.text ?? t("原审阅问题无法定位");
  const criterion = payload.criteria.find(criterion => criterion.id === target.id);
  return criterion ? [criterion.stepTitle, criterion.text].filter(Boolean).join(" · ") : t("原验收条件无法定位");
}
export function FeedbackSourceState({ source }: { source: FeedbackLocalSource }) {
  useI18n();
  return <aside className="wf-source-state" data-source-state={source.state} data-testid="feedback-source-state">
    <ShieldCheck size={19}/><div><strong>{t(source.state === "matching-plan" ? "本机目标计划与审阅来源一致" : source.state === "changed-plan" ? "本机计划已变化，反馈仍属于原版本" : "暂时无法复核本机原目标")}</strong>
      <p>{t("这里只比较目标计划。当前工作区文件是否仍等于封存产物，需要另外读取并核对。")}</p>
      <small>{formatDate(source.checkedAt)}</small>{source.issue && <p>{feedbackMessage(source.issue)}</p>}
    </div>
  </aside>;
}
export function FeedbackRequestSummary({ payload }: { payload: FeedbackPayload }) {
  useI18n();
  return <section className="wf-request-summary" data-testid="feedback-request-summary">
    <div className="wf-source-heading"><FileCheck2 size={23}/><div><h3>{payload.title}</h3><p>{payload.delivery.projectName} · {payload.delivery.workTitle}</p></div></div>
    <p className="wf-user-text">{payload.brief}</p>
    <dl className="wf-facts"><dt>{t("固定交付版本")}</dt><dd><code>{payload.delivery.id}</code></dd><dt>{t("交付清单 SHA256")}</dt><dd><code>{payload.delivery.manifestSha256}</code></dd><dt>{t("原目标运行")}</dt><dd><code>{payload.delivery.runId}</code></dd><dt>{t("原目标人工接受时间")}</dt><dd>{formatDate(payload.delivery.acceptedAt)}</dd><dt>{t("审阅请求完整指纹")}</dt><dd><code>{payload.fingerprint}</code></dd></dl>
    <div className="wf-counts"><span><b>{payload.criteria.length}</b>{t("项原验收条件")}</span><span><b>{payload.artifacts.length}</b>{t("份固定产物")}</span><span><b>{payload.questions.length}</b>{t("个明确审阅问题")}</span></div>
    <details open={payload.criteria.length < 8}><summary>{t("核对全部原验收条件")}</summary><ol className="wf-criteria">{payload.criteria.map(criterion => <li key={criterion.id}><small>{criterion.stepTitle || t("整体目标")}{criterion.required && <span> · {t("必需条件")}</span>}</small><p>{criterion.text}</p><code>{criterion.id}</code></li>)}</ol></details>
    <details><summary>{t("核对实际封存产物")}</summary><div className="wf-table"><table><thead><tr><th>{t("产物相对路径")}</th><th>{t("大小")}</th><th>SHA256</th></tr></thead><tbody>{payload.artifacts.map(file => <tr key={file.path}><td><code>{file.relative}</code><small>{file.path}</small></td><td>{file.bytes.toLocaleString()} B</td><td><code>{file.sha256}</code></td></tr>)}</tbody></table></div></details>
    <section className="wf-questions"><h4><MessageSquareText size={17}/>{t("这次希望审阅者回答的问题")}</h4>{payload.questions.length ? <ol>{payload.questions.map(question => <li key={question.id}>{question.text}</li>)}</ol> : <p>{t("没有额外问题；审阅者仍可对整体、验收条件和产物提出意见。")}</p>}</section>
  </section>;
}
export function FeedbackDocumentContents({ document, payload, rawSha256, children }: { document: FeedbackDocument; payload: FeedbackPayload; rawSha256: string; children?: (entry: FeedbackDocument["entries"][number]) => React.ReactNode }) {
  useI18n();
  return <section className="wf-document" data-testid="feedback-document">
    <div className="wf-reviewer"><MessageSquareText size={22}/><div><h3>{document.reviewer}</h3><p>{t("离线填写的审阅者名称，未经身份认证。")}</p><small>{t("反馈填写时间：{time}", { time: formatDate(document.submittedAt) })}</small></div><span>{t("{count} 条原始意见", { count: document.entries.length })}</span></div>
    <details className="wf-document-proof"><summary>{t("核对原反馈身份与文件指纹")}</summary><dl className="wf-facts"><dt>{t("外部反馈身份")}</dt><dd><code>{document.id}</code></dd><dt>{t("原审阅请求")}</dt><dd><code>{document.reviewId}</code></dd><dt>{t("原请求指纹")}</dt><dd><code>{document.requestFingerprint}</code></dd><dt>{t("原反馈文件 SHA256")}</dt><dd><code>{rawSha256}</code></dd></dl></details>
    <div className="wf-feedback-entries">{document.entries.map((entry, index) => <article key={entry.id} data-feedback-entry={entry.id}>
      <header><span className="wf-entry-number">{index + 1}</span><div><small>{t(feedbackTargetKindLabels[entry.target.kind])}</small><h4>{feedbackTargetText(entry.target, payload)}</h4></div><span className="wf-verdict" data-verdict={entry.verdict}>{t(feedbackVerdictLabels[entry.verdict])}</span></header>
      <blockquote>{entry.comment}</blockquote>{children?.(entry)}
    </article>)}</div>
  </section>;
}
