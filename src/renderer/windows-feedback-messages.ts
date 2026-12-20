import { errorText, t } from "./i18n";

export function feedbackMessage(source: string): string {
  const prefixes = [
    ["外部审阅记录无法读取，原文件已保留：", "外部审阅记录无法读取，原文件已保留：{reason}"],
    ["封存包存储无法恢复，原数据已保留：", "封存包存储无法恢复，原数据已保留：{reason}"],
  ];
  for (const [prefix, template] of prefixes) if (source.startsWith(prefix)) return t(template, { reason: t(source.slice(prefix.length)) });
  return t(source);
}
export const feedbackError = (error: unknown) => feedbackMessage(errorText(error));
