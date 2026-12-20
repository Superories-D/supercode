import { expect, it } from "vitest";
import { colorContrast, windowsAppearanceStyle } from "../src/renderer/windows-theme";

it("leaves existing themes unchanged without custom colors", () => {
  expect(windowsAppearanceStyle({ theme: "dark", notifications: true }, true).variables).toEqual({});
  expect(windowsAppearanceStyle({ theme: "system", notifications: true }, false).colorScheme).toBe("light");
  expect(windowsAppearanceStyle({ theme: "light", notifications: true, background: "url(unsafe)", foreground: "red" }, false).variables).toEqual({});
});
it("applies imported custom background and repairs unreadable foreground choices", () => {
  const result = windowsAppearanceStyle({ theme: "dark", notifications: true, background: "#ffffff", foreground: "#ffffff" }, true);
  expect(result.variables["--bg"]).toBe("#ffffff"); expect(result.variables["--text"]).toBe("#000000");
  expect(result.colorScheme).toBe("light"); expect(result.adjustedForeground).toBe(true);
  for (const key of ["--bg", "--surface", "--control", "--sidebar"]) expect(colorContrast(result.variables["--text"], result.variables[key])).toBeGreaterThanOrEqual(4.5);
});
it("keeps text readable for borderline mid-tone backgrounds and custom panel colors", () => {
  for (const background of ["#777777", "#767676", "#111827", "#f8e6d8", "#ec2020", "#4b62ad"]) {
    const { variables } = windowsAppearanceStyle({ theme: "dark", notifications: true, background, foreground: background }, true);
    for (const key of ["--bg", "--surface", "--control"]) expect(colorContrast(variables["--text"], variables[key])).toBeGreaterThanOrEqual(4.5);
  }
});
it("retains readable custom text and protects foreground-only changes", () => {
  const custom = windowsAppearanceStyle({ theme: "dark", notifications: true, background: "#111827", foreground: "#e8e8eb" }, true);
  expect(custom.variables["--text"]).toBe("#e8e8eb"); expect(custom.adjustedForeground).toBe(false);
  const onlyText = windowsAppearanceStyle({ theme: "dark", notifications: true, foreground: "#222222" }, true);
  expect(onlyText.variables["--bg"]).toBeUndefined(); expect(colorContrast(onlyText.variables["--text"], "#242426")).toBeGreaterThanOrEqual(4.5);
});
