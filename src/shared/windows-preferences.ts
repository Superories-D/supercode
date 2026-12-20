import { z } from "zod";

const color = z.string().regex(/^#[a-f0-9]{6}$/i);
const font = z.string().max(200).refine((value) => !/[\u0000-\u001f\u007f;{}:/\\<>]/.test(value) && !/url\s*\(/i.test(value));

/** The Windows desktop accepts only fields that have a real settings control. */
export const windowsDesktopPreferencePatchSchema = z.object({
  theme: z.enum(["dark", "light", "system"]).optional(),
  notifications: z.boolean().optional(),
  startMinimized: z.boolean().optional(),
  closeToTray: z.boolean().optional(),
  preventSleep: z.boolean().optional(),
  privateNotifications: z.boolean().optional(),
  language: z.enum(["auto", "zh-CN", "zh-TW", "en", "ja"]).optional(),
  textSize: z.number().int().min(12).max(20).optional(),
  codeSize: z.number().int().min(10).max(20).optional(),
  accent: color.optional(),
  background: color.optional(),
  foreground: color.optional(),
  uiFont: font.optional(),
  codeFont: font.optional(),
  enterSends: z.boolean().optional(),
  followUp: z.enum(["queue", "steer"]).optional(),
  reduceMotion: z.boolean().optional(),
}).strict();

export const windowsDesktopPreferencesSchema = windowsDesktopPreferencePatchSchema.extend({
  theme: z.enum(["dark", "light", "system"]),
  notifications: z.boolean(),
});

export type WindowsDesktopPreferences = z.infer<typeof windowsDesktopPreferencesSchema>;
export type WindowsDesktopPreferencePatch = z.infer<typeof windowsDesktopPreferencePatchSchema>;

export interface WindowsPreferenceStatus {
  revision: number;
  source: "primary" | "legacy" | "previous" | "defaults";
  recovered: boolean;
  preserved: number;
}

/** Portable profiles intentionally contain appearance only, never runtime policy. */
export const windowsAppearanceSchema = windowsDesktopPreferencePatchSchema.pick({
  theme: true,
  textSize: true,
  codeSize: true,
  accent: true,
  background: true,
  foreground: true,
  uiFont: true,
  codeFont: true,
  reduceMotion: true,
}).strict();

export const windowsAppearanceProfileSchema = z.object({
  kind: z.literal("codex-relay-windows-appearance"),
  version: z.literal(1),
  appearance: windowsAppearanceSchema.refine((value) => Object.keys(value).length > 0),
}).strict();

export type WindowsAppearance = z.infer<typeof windowsAppearanceSchema>;
export type WindowsAppearanceProfile = z.infer<typeof windowsAppearanceProfileSchema>;
export const windowsAppearanceKeys = ["theme", "textSize", "codeSize", "accent", "background", "foreground", "uiFont", "codeFont", "reduceMotion"] as const;

export function createWindowsAppearanceProfile(preferences: WindowsDesktopPreferences): WindowsAppearanceProfile {
  const appearance: Record<string, unknown> = {};
  for (const key of windowsAppearanceKeys) {
    const value = preferences[key];
    if (value !== undefined) appearance[key] = value;
  }
  return windowsAppearanceProfileSchema.parse({ kind: "codex-relay-windows-appearance", version: 1, appearance });
}

export interface WindowsAppearancePreview {
  revision: number;
  fingerprint: string;
  profile: WindowsAppearanceProfile;
  changes: { key: keyof WindowsAppearance; before: string | number | boolean | null; after: string | number | boolean }[];
}
