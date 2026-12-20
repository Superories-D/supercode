import { useEffect, useRef, useState } from "react";
import type { ZodType } from "zod";
import { errorText, t } from "./i18n";

export function useContinuityDraft<T>(key: string, initial: () => T, schema: ZodType<T>) {
  const load = () => { try { const raw = localStorage.getItem(key); if (!raw) return { value: initial(), restored: false, issue: "", invalid: false }; if (raw.length > 600000) throw Error(t("本机草稿超过读取范围，原记录已保留。")); const result = schema.safeParse(JSON.parse(raw)); if (!result.success) throw Error(t("本机草稿无法验证，原记录已保留；可复制后重新开始。")); return { value: result.data, restored: true, issue: "", invalid: false }; } catch (cause) { return { value: initial(), restored: false, issue: errorText(cause), invalid: true }; } };
  const [loaded] = useState(load), [value, setValue] = useState(loaded.value), [issue, setIssue] = useState(loaded.issue), [blocked, setBlocked] = useState(loaded.invalid), [restored, setRestored] = useState(loaded.restored);
  const skip = useRef(false);
  useEffect(() => {
    if (blocked || skip.current) return;
    try { const serialized = JSON.stringify(value); if (serialized.length > 600000) throw Error(t("本机草稿超过可保存范围，请复制当前内容并精简。")); localStorage.setItem(key, serialized); if (localStorage.getItem(key) !== serialized) throw Error(t("本机草稿未能确认保存，请复制当前内容。")); setIssue(""); }
    catch (cause) { setIssue(errorText(cause)); }
  }, [value, blocked, key]);
  const clear = () => { skip.current = true; try { localStorage.removeItem(key); } catch (cause) { setIssue(errorText(cause)); } };
  const reset = () => { setValue(initial()); setBlocked(false); setRestored(false); setIssue(""); skip.current = false; };
  const raw = () => { try { return localStorage.getItem(key) || JSON.stringify(value, null, 2); } catch { return JSON.stringify(value, null, 2); } };
  return { value, setValue, issue, blocked, restored, clear, reset, raw };
}
