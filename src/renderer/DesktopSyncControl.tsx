import React, { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { t, useI18n } from "./i18n";

type Status = {
  enabled: boolean; home: string; running: boolean; linked: number;
  lastSyncedAt?: number; issues: { id: string; message: string }[];
};
export function DesktopSyncControl({ call }: { call: (name: string, args?: unknown) => Promise<any> }) {
  useI18n();
  const [status, setStatus] = useState<Status>();
  const [home, setHome] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true, reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const next = await call("history.sync.status");
        if (alive) { setStatus(next); setHome(value => value || next?.home || ""); }
      } catch (error) { if (alive) setError(String(error)); }
      finally { reading = false; }
    };
    void read();
    const timer = setInterval(read, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [call]);
  const run = async (method: string, args?: unknown) => {
    setBusy(true); setError("");
    try { setStatus(await call(method, args)); }
    catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  };
  return <section className="account-selection studio-sync-card" aria-busy={busy}>
    <h2><RefreshCw size={18} />{t("Codex 桌面端自动同步")}</h2>
    <p>{t("共享聊天列表、消息记录、标题和归档状态。新任务自动写入共享记录，同一聊天由一个客户端续写，另一端可读取更新。")}</p>
    <label>{t("Codex 数据目录")}<input value={home} disabled={busy || status?.enabled || !!status?.linked} onChange={event => setHome(event.target.value)} /></label>
    <label className="studio-switch-row"><input className="studio-switch-input" role="switch" type="checkbox" checked={status?.enabled ?? false} disabled={busy || !status} onChange={event => void run("history.sync.configure", { enabled: event.target.checked, home })} />{t("启用自动同步")}</label>
    <button disabled={busy || !status?.enabled || status.running} onClick={() => void run("history.sync.now")}><RefreshCw size={14} className={status?.running ? "spin" : ""} />{t("立即同步")}</button>
    <p role="status">{status?.running ? t("正在同步聊天…") : status?.lastSyncedAt ? `${t("上次同步")} ${new Date(status.lastSyncedAt).toLocaleString()}` : ""}</p>
    <p>{t("关闭自动同步会暂停发现和刷新；已连接的聊天继续使用共享记录。冲突和迁移失败会列在下方，处理后自动重试。")}</p>
    {error && <p className="panel-error" role="alert">{error}</p>}
    {!!status?.issues?.length && <ul>{status.issues.map(issue => <li key={issue.id}>{issue.id} — {issue.message}</li>)}</ul>}
  </section>;
}
