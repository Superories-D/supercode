import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { probeCockpitAntigravity } from "../src/core/cockpit-antigravity";
import { antigravityTokenFile } from "../src/core/antigravity-profile";
import { GeminiRpc } from "../src/core/gemini-rpc";

vi.mock("../src/core/gemini-rpc", () => ({ GeminiRpc: { open: vi.fn() } }));

const initialized = { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
const network = vi.fn(() => { throw Error("Unexpected network request"); });
const rpc = { call: vi.fn(), notify: vi.fn(), close: vi.fn() };
let home: string;

beforeEach(async () => {
  vi.stubGlobal("fetch", network.mockClear());
  home = await fs.mkdtemp(path.join(os.tmpdir(), "supercode-acp-"));
  rpc.call.mockReset();
  rpc.notify.mockReset();
  rpc.close.mockReset().mockResolvedValue(undefined);
  vi.mocked(GeminiRpc.open).mockReset().mockResolvedValue(rpc as unknown as GeminiRpc);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(home, { recursive: true, force: true });
  expect(network).not.toHaveBeenCalled();
});

describe("Antigravity model discovery via native ACP", () => {
  it("uses a read-only private profile and exposes only model metadata", async () => {
    rpc.call.mockResolvedValueOnce(initialized).mockResolvedValueOnce({
      models: {
        currentModelId: "model",
        availableModels: [{ modelId: "model", name: "Example", email: "test@example.test", quota: { remainingFraction: 0.2 } }],
      },
    });
    const models = await probeCockpitAntigravity("mock-agy", home);
    expect(GeminiRpc.open).toHaveBeenCalledWith("mock-agy", home,
      expect.arrayContaining(["acp", "--gemini-dir", path.join(home, ".gemini"), "--sandbox"]));
    expect(rpc.call.mock.calls.map(([method]) => method)).toEqual(["initialize", "session/new"]);
    expect(rpc.call.mock.calls[0][1]).toMatchObject({
      clientInfo: { name: "codex-relay", title: "Supercode" },
      clientCapabilities: { auth: { terminal: false }, fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    expect(rpc.notify).toHaveBeenCalledWith("initialized", {});
    expect(rpc.call.mock.calls[1][1]).toEqual({ cwd: home, mcpServers: [] });
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ model: "model", displayName: "Example", isDefault: true, availability: "unknown" });
    expect(models[0].quota).toBeUndefined();
    expect(JSON.stringify(models)).not.toContain("test@example.test");
    expect(rpc.close).toHaveBeenCalledOnce();
    await expect(fs.access(antigravityTokenFile(home))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([{}, { authMethods: [] }, { authMethods: [{ id: "other" }] }])("stops before creating a session without native shared authentication", async result => {
    rpc.call.mockResolvedValueOnce(result);
    await expect(probeCockpitAntigravity("mock-agy", home)).rejects.toMatchObject({ kind: "auth" });
    expect(rpc.call).toHaveBeenCalledOnce();
    expect(rpc.notify).not.toHaveBeenCalled();
    expect(rpc.close).toHaveBeenCalledOnce();
  });

  it("rejects an incompatible ACP server", async () => {
    rpc.call.mockResolvedValueOnce({ ...initialized, agentInfo: { name: "Other" } });
    await expect(probeCockpitAntigravity("mock-agy", home)).rejects.toThrow("agy");
    expect(rpc.call).toHaveBeenCalledOnce();
    expect(rpc.close).toHaveBeenCalledOnce();
  });

  it("rejects empty model catalogs without falling back to another login", async () => {
    rpc.call.mockResolvedValueOnce(initialized).mockResolvedValueOnce({ models: { availableModels: [] } });
    await expect(probeCockpitAntigravity("mock-agy", home)).rejects.toMatchObject({ kind: "auth" });
    expect(rpc.call).toHaveBeenCalledTimes(2);
    expect(rpc.close).toHaveBeenCalledOnce();
  });

  it("removes any stale local token before launch and on failed shutdown", async () => {
    const file = antigravityTokenFile(home);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "obsolete fixture");
    rpc.call.mockImplementationOnce(async () => {
      await expect(fs.access(file)).rejects.toMatchObject({ code: "ENOENT" });
      await fs.writeFile(file, "transient fixture");
      return initialized;
    }).mockRejectedValueOnce(Error("session failed"));
    rpc.close.mockRejectedValueOnce(Error("close failed"));
    await expect(probeCockpitAntigravity("mock-agy", home)).rejects.toThrow("close failed");
    await expect(fs.access(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect(rpc.close).toHaveBeenCalledOnce();
  });
});
