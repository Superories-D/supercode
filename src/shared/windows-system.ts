/** Public, privacy-safe contracts for the Windows desktop integration. */
export interface WindowsSystemPreferences {
  taskbarProgress: boolean;
  notifications: {
    completed: boolean;
    attention: boolean;
    quietHours: { enabled: boolean; start: string; end: string };
    snoozeUntil: number;
  };
}
export interface WindowsSettingsView {
  revision: number;
  preferences: WindowsSystemPreferences;
  issue?: string;
}
export interface WindowsStartupView {
  supported: boolean;
  reason?: string;
  enabled: boolean;
  launchHidden: boolean;
  registered?: boolean;
  blockedBySystem?: boolean;
}
export interface WindowsPresence {
  active: number;
  queued: number;
  paused: number;
  attention: number;
  dispatchPaused: boolean;
  kind: "idle" | "active" | "paused" | "attention";
}
export interface WindowsRecoveryView {
  state: "healthy" | "recovering" | "attention";
  reloads: number;
  lastReason?: string;
  updatedAt: number;
}
export interface WindowsShutdownView {
  state: "idle" | "running" | "failed" | "complete";
  current?: string;
  completed: string[];
  failed?: string;
  issue?: string;
  startedAt?: number;
}
export interface WindowsAbout {
  appVersion: string;
  sourceVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  electron: string;
  chromium: string;
  node: string;
  mode: "installed" | "portable" | "unpacked" | "development";
  build?: { source: string; createdAt: string; version: string };
}
export interface WindowsHealth {
  checkedAt: number;
  checks: { id: string; status: "ok" | "warning" | "error"; title: string; detail: string }[];
  memory: { processBytes: number; freeSystemBytes: number; totalSystemBytes: number };
  disk?: { availableBytes: number };
}
export interface WindowsSystemView {
  available: boolean;
  settings: WindowsSettingsView;
  startup: WindowsStartupView;
  presence: WindowsPresence;
  recovery: WindowsRecoveryView;
  shutdown: WindowsShutdownView;
  about: WindowsAbout;
  health: WindowsHealth;
}
