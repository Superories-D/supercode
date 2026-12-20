import type { DesktopData } from "../core/desktop";

const color = (input?: string) => input && /^#[0-9a-f]{6}$/i.test(input) ? input.toLowerCase() : undefined;
const channels = (hex: string) => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
const luminance = (hex: string) => channels(hex).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
export function colorContrast(first: string, second: string) {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
function mix(first: string, second: string, amount: number) {
  const a = channels(first), b = channels(second);
  return `#${a.map((value, index) => Math.round(value + (b[index] - value) * amount).toString(16).padStart(2, "0")).join("")}`;
}
function readable(candidate: string, backgrounds: string[]) {
  const score = (value: string) => Math.min(...backgrounds.map(background => colorContrast(value, background)));
  return score(candidate) >= 4.5 ? candidate : score("#ffffff") > score("#000000") ? "#ffffff" : "#000000";
}

/** Existing themes remain unchanged until a custom background/foreground is present. */
export function windowsAppearanceStyle(preferences: DesktopData["preferences"], systemDark: boolean) {
  const light = preferences.theme === "light" || (preferences.theme === "system" && !systemDark);
  const scheme: "light" | "dark" = light ? "light" : "dark";
  const customBackground = color(preferences.background), customForeground = color(preferences.foreground);
  if (!customBackground && !customForeground) return { variables: {} as Record<string, string>, colorScheme: scheme, adjustedForeground: false };
  const background = customBackground || (light ? "#ffffff" : "#18181a");
  const candidate = customForeground || (light ? "#27272c" : "#e8e8eb");
  if (!customBackground) {
    const foreground = readable(candidate, [background, light ? "#f7f7f8" : "#242426"]);
    return { variables: { "--text": foreground } as Record<string, string>, colorScheme: scheme, adjustedForeground: !!customForeground && foreground !== customForeground };
  }
  const foreground = readable(candidate, [background]);
  const dark = luminance(background) < luminance(foreground);
  const awayFromText = dark ? "#000000" : "#ffffff";
  const surface = mix(background, awayFromText, .07), chrome = mix(background, awayFromText, .1), control = mix(background, awayFromText, .13);
  const secondary = readable(mix(background, foreground, .72), [background, surface, control]);
  return {
    colorScheme: (dark ? "dark" : "light") as "dark" | "light",
    adjustedForeground: !!customForeground && foreground !== customForeground,
    variables: {
      "--bg": background, "--text": foreground, "--surface": surface, "--chrome": chrome, "--sidebar": chrome, "--control": control,
      "--line": mix(background, foreground, .18), "--strong-line": mix(background, foreground, .35), "--subtle": secondary, "--muted": secondary,
      "--hover": mix(background, foreground, .05), "--selection": mix(background, foreground, .1),
    } as Record<string, string>,
  };
}
