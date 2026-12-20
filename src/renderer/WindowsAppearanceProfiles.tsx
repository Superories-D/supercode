import React, { useRef, useState } from "react";
import { Download, Upload, Check, LoaderCircle } from "lucide-react";
import type { WindowsAppearance, WindowsAppearancePreview } from "../shared/windows-preferences";
import { errorText, t, useI18n } from "./i18n";
import "./windows-settings.css";

type Call = (name: string, args?: unknown) => Promise<any>;

export function appearanceFieldLabel(key: keyof WindowsAppearance): string {
  const names: Record<keyof WindowsAppearance, string> = {
    theme: t("主题"), textSize: t("聊天字号"), codeSize: t("代码字号"), accent: t("强调色"),
    background: t("背景颜色"), foreground: t("文字颜色"), uiFont: t("界面字体"),
    codeFont: t("代码字体"), reduceMotion: t("减少动态效果"),
  };
  return names[key];
}

export function appearanceValue(value: string | number | boolean | null): string {
  if (value === null) return t("使用默认值");
  if (typeof value === "boolean") return value ? t("开启") : t("关闭");
  if (value === "light") return t("浅色");
  if (value === "dark") return t("深色");
  if (value === "system") return t("跟随系统");
  return String(value);
}

export function WindowsAppearanceProfiles({ call, changed }: { call: Call; changed: () => void }) {
  useI18n();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<WindowsAppearancePreview>();
  const run = async (work: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError(""); setNotice("");
    try { await work(); }
    catch (failure) { setError(errorText(failure)); }
    finally { pending.current = false; setBusy(false); }
  };
  return (
    <section className="windows-settings-card windows-appearance-profiles" aria-labelledby="windows-appearance-heading" aria-busy={busy}>
      <header><h2 id="windows-appearance-heading">{t("可携带的外观方案")}</h2><span className="windows-settings-tag">JSON</span></header>
      <p>{t("将主题、字体、颜色和动态效果保存为方案，在其他 Windows 电脑上先预览再应用。")}</p>
      <p className="windows-settings-caption">{t("方案仅包含外观设置，账户、项目、计划任务和个人指令保持在当前电脑。")}</p>
      <div className="windows-settings-actions">
        <button disabled={busy} onClick={() => void run(async () => {
          const result = await call("windows.appearance.export");
          if (result?.saved) setNotice(t("外观方案已导出"));
        })}><Download size={15} />{t("导出外观方案")}</button>
        <button disabled={busy} onClick={() => void run(async () => {
          const value = await call("windows.appearance.preview");
          if (value) setPreview(value);
        })}><Upload size={15} />{t("选择方案并预览")}</button>
        {busy && <span role="status"><LoaderCircle size={14} className="spin" />{t("正在处理设置…")}</span>}
      </div>
      {error && <p className="windows-settings-error" role="alert">{error}</p>}
      {notice && <p className="windows-settings-success" role="status"><Check size={14} />{notice}</p>}
      {preview && <section className="windows-profile-preview" aria-labelledby="windows-profile-preview-heading">
        <h3 id="windows-profile-preview-heading">{t("应用前预览")}</h3>
        {preview.changes.length ? <>
          <p>{t("将更新 {count} 项外观设置。未列出的设置保留当前值。", { count: preview.changes.length })}</p>
          <div className="windows-settings-table-scroll" tabIndex={0} role="region" aria-label={t("外观设置差异")}>
            <table><thead><tr><th scope="col">{t("设置项")}</th><th scope="col">{t("当前值")}</th><th scope="col">{t("方案值")}</th></tr></thead>
              <tbody>{preview.changes.map((change) => <tr key={change.key}>
                <th scope="row">{appearanceFieldLabel(change.key)}</th>
                <td>{appearanceValue(change.before)}</td><td>{appearanceValue(change.after)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </> : <p>{t("此方案与当前外观一致，无需更改。")}</p>}
        <div className="windows-settings-actions">
          <button className="windows-settings-primary" disabled={busy || !preview.changes.length} onClick={() => void run(async () => {
            const { profile, revision, fingerprint } = preview;
            await call("windows.appearance.apply", { profile, revision, fingerprint });
            changed(); setPreview(undefined); setNotice(t("外观方案已应用"));
          })}><Check size={15} />{t("应用已预览的更改")}</button>
          <button disabled={busy} onClick={() => setPreview(undefined)}>{t("关闭预览")}</button>
        </div>
      </section>}
    </section>
  );
}
