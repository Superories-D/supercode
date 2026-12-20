import { afterEach, expect, it, vi } from "vitest";
import { runtimeNetworkEnvironment, setRuntimeProxyResolver } from "../src/core/runtime-network";
afterEach(() => setRuntimeProxyResolver());
it("passes the system proxy to native CLIs and bypasses loopback tool connections", async () => {
  setRuntimeProxyResolver(async () => "PROXY 127.0.0.1:10808; DIRECT");
  const input = { CODEX_HOME: "private", PATH: "bin" };
  const env = await runtimeNetworkEnvironment(input, "https://chatgpt.com");
  expect(env).toMatchObject({ HTTPS_PROXY: "http://127.0.0.1:10808/", HTTP_PROXY: "http://127.0.0.1:10808/", NO_PROXY: "localhost,127.0.0.1,::1", CODEX_HOME: "private" });
  expect(input).not.toHaveProperty("HTTPS_PROXY");
});
it("preserves explicit environment proxy settings and system bypass rules", async () => {
  const resolve = vi.fn(async () => "PROXY 127.0.0.1:10808");
  setRuntimeProxyResolver(resolve);
  const input = { https_proxy: "http://configured:1234", no_proxy: "internal" };
  expect(await runtimeNetworkEnvironment(input, "https://chatgpt.com")).toEqual(input);
  expect(resolve).not.toHaveBeenCalled();
  setRuntimeProxyResolver(async () => "DIRECT");
  expect(await runtimeNetworkEnvironment({}, "https://chatgpt.com")).toEqual({});
});
