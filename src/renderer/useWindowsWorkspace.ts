import { useEffect, useSyncExternalStore } from "react";
import { WindowsWorkspaceStore, WORKSPACE_BACKUP_KEY, WORKSPACE_STORAGE_KEY } from "./windows-workspace-store";

let store: WindowsWorkspaceStore | undefined;
export function windowsWorkspaceStore() {
  if (!store) store = new WindowsWorkspaceStore({
    getItem: key => globalThis.localStorage.getItem(key),
    setItem: (key, value) => globalThis.localStorage.setItem(key, value),
  });
  return store;
}
export function useWindowsWorkspace() {
  const current = windowsWorkspaceStore();
  const state = useSyncExternalStore(current.subscribe, current.getSnapshot, current.getSnapshot);
  useEffect(() => {
    const update = (event: StorageEvent) => { if (event.key === null || event.key === WORKSPACE_STORAGE_KEY || event.key === WORKSPACE_BACKUP_KEY) current.refresh(); };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [current]);
  return { state, store: current };
}
