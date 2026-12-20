export interface DesktopKey {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
}
export type DesktopShortcut = "commands" | "search" | "newChat" | "sidebar" | "terminal" | "settings" | "back" | "forward" | "escape";

export function desktopShortcut(event: DesktopKey, context: { modal: boolean; terminal: boolean }): DesktopShortcut | undefined {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || context.modal) return undefined;
  const key = event.key.toLowerCase(), mod = event.ctrlKey || event.metaKey;
  if (event.altKey && !mod && !event.shiftKey) return key === "arrowleft" ? "back" : key === "arrowright" ? "forward" : undefined;
  // AltGraph commonly reports Ctrl+Alt on Windows; it must remain text input.
  if (event.altKey) return undefined;
  if (mod && event.shiftKey) return key === "p" ? "commands" : key === "o" ? "newChat" : undefined;
  if (mod && !event.shiftKey && !context.terminal) return key === "k" ? "commands" : key === "p" ? "search" : key === "b" ? "sidebar" : key === "j" ? "terminal" : key === "," ? "settings" : undefined;
  if (!mod && !event.shiftKey && !context.terminal && key === "escape") return "escape";
  return undefined;
}
