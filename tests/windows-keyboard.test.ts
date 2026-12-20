import { expect, it } from "vitest";
import { desktopShortcut, type DesktopKey } from "../src/renderer/windows-keyboard";
const normal = { modal: false, terminal: false };

it("resolves exact Windows chords consistently across key capitalization", () => {
  expect(desktopShortcut({ key: "P", ctrlKey: true, shiftKey: true }, normal)).toBe("commands");
  expect(desktopShortcut({ key: "K", ctrlKey: true }, normal)).toBe("commands");
  expect(desktopShortcut({ key: "p", ctrlKey: true }, normal)).toBe("search");
  expect(desktopShortcut({ key: "B", ctrlKey: true }, normal)).toBe("sidebar");
  expect(desktopShortcut({ key: "ArrowLeft", altKey: true }, normal)).toBe("back");
  expect(desktopShortcut({ key: "ArrowRight", altKey: true }, normal)).toBe("forward");
  expect(desktopShortcut({ key: "k", ctrlKey: true, shiftKey: true }, normal)).toBeUndefined();
});
it("does not hijack IME composition, AltGraph, already-handled keys or auto-repeat", () => {
  const command: DesktopKey = { key: "p", ctrlKey: true, shiftKey: true };
  for (const guard of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }, { altKey: true }]) expect(desktopShortcut({ ...command, ...guard }, normal)).toBeUndefined();
});
it("leaves modal cancellation to the topmost native dialog", () => {
  expect(desktopShortcut({ key: "Escape" }, { ...normal, modal: true })).toBeUndefined();
  expect(desktopShortcut({ key: "k", ctrlKey: true }, { ...normal, modal: true })).toBeUndefined();
  expect(desktopShortcut({ key: "Escape" }, normal)).toBe("escape");
});
it("preserves terminal editing chords while retaining explicit global command navigation", () => {
  const context = { modal: false, terminal: true };
  for (const key of ["k", "p", "b", "j", ","]) expect(desktopShortcut({ key, ctrlKey: true }, context)).toBeUndefined();
  expect(desktopShortcut({ key: "Escape" }, context)).toBeUndefined();
  expect(desktopShortcut({ key: "P", ctrlKey: true, shiftKey: true }, context)).toBe("commands");
});
