import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { GeminiRpc } from "../src/core/gemini-rpc";

function fakeChild() {
  const child: any = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.exitCode = null; child.signalCode = null; child.pid = 123;
  return child;
}

describe("Gemini ACP JSON-RPC transport", () => {
  it("routes responses, notifications, and client requests", async () => {
    const child = fakeChild();
    const rpc = new (GeminiRpc as any)(child, "C:/temp/gemini-home", "nonce") as GeminiRpc;
    const request = rpc.call("initialize", { protocolVersion: 1 });
    const wire = child.stdin.read().toString();
    const sent = JSON.parse(wire);
    expect(sent).toMatchObject({ jsonrpc: "2.0", method: "initialize", params: { protocolVersion: 1 } });
    const notifications: any[] = [], requests: any[] = [];
    rpc.on("session/update", value => notifications.push(value));
    rpc.on("request", value => requests.push(value));
    child.stdout.write(JSON.stringify({ id: sent.id, result: { protocolVersion: 1 } }) + "\n");
    child.stdout.write(JSON.stringify({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk" } } }) + "\n");
    child.stdout.write(JSON.stringify({ id: 19, method: "session/request_permission", params: {} }) + "\n");
    await expect(request).resolves.toEqual({ protocolVersion: 1 });
    expect(notifications).toHaveLength(1);
    expect(requests[0].id).toBe(19);
    rpc.respond(19, { ok: true });
    expect(JSON.parse(child.stdin.read().toString())).toMatchObject({ id: 19, result: { ok: true } });
    // The fake child is not a live managed process; avoid invoking close/terminateTree.
  });
});
