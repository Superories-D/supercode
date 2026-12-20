import { errorText, t } from "./i18n";
import { missionValidationIssue } from "./windows-mission-forms-model";

export function missionErrorText(cause: unknown): string {
  const issue = missionValidationIssue(cause);
  return issue ? t("请检查{field}：{reason}", { field: t(issue.field), reason: t(issue.reason) }) : errorText(cause);
}
