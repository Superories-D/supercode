import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { createDesktopIncident, DesktopErrorBoundary, DesktopRecoveryScreen } from "../src/renderer/DesktopErrorBoundary";
import { setLanguage } from "../src/renderer/i18n";

afterEach(() => setLanguage("zh-CN"));

it("retains only a safe error kind and incident time, never the message, stack or thrown values", () => {
  const error = new TypeError("access_token=secret task: private prompt C:\\Users\\hidden");
  error.stack = "private stack trace";
  const incident = createDesktopIncident(error, 12345);
  expect(incident).toEqual({ kind: "TypeError", code: "UI-9IX", at: 12345 });
  expect(JSON.stringify(incident)).not.toMatch(/token|secret|prompt|hidden|private/);
  const unusual = new Error("not rendered"); unusual.name = "private account address";
  expect(createDesktopIncident(unusual, 1).kind).toBe("RenderError");
  expect(createDesktopIncident({ message: "arbitrary private value" }, 1).kind).toBe("RenderError");
});

it("keeps the recovery view usable for unusual thrown values and invalid times", () => {
  const error = new Proxy(new Error("no"), { get() { throw new Error("unexpected property access"); } });
  expect(createDesktopIncident(error, Infinity)).toEqual({ kind: "RenderError", code: "UI-0", at: 0 });
  expect(createDesktopIncident(null, -1).at).toBe(0);
  expect(createDesktopIncident(undefined, 8_640_000_000_000_001).at).toBe(0);
});

it("renders keyboard-accessible retry and support controls without executing either action", () => {
  const retry = vi.fn(), support = vi.fn();
  const html = renderToStaticMarkup(<DesktopRecoveryScreen incident={createDesktopIncident(new Error("private"), 1000)} attempts={0} retry={retry} support={support} />);
  expect(html).toContain('data-testid="desktop-recovery-screen"');
  expect(html).toContain('data-testid="desktop-recovery-retry"');
  expect(html).toContain('data-testid="desktop-recovery-support"');
  expect(html).toContain('role="alert"');
  expect(html).toContain('tabindex="-1"');
  expect(html).not.toContain("private");
  expect(retry).not.toHaveBeenCalled();
  expect(support).not.toHaveBeenCalled();
});

it("preserves the original renderer when healthy and offers support after repeated errors", () => {
  const call = vi.fn();
  const boundary = new DesktopErrorBoundary({ children: <div>existing renderer</div>, call });
  expect(renderToStaticMarkup(boundary.render())).toBe("<div>existing renderer</div>");
  boundary.state = { attempts: 3, showSupport: false, ...DesktopErrorBoundary.getDerivedStateFromError(new Error("raw failure")) };
  const html = renderToStaticMarkup(boundary.render());
  expect(html).toContain("界面已重试 3 次");
  expect(html).not.toContain("raw failure");
  expect(call).not.toHaveBeenCalled();
});
