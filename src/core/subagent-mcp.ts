import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { subagentToolFailure, SubagentToolError } from "./subagent-tools";

export interface SubagentTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
// Stateless Streamable HTTP. Actor identity comes from a private capability URL,
// never from model-supplied arguments. Nothing is published outside loopback.
export class SubagentMcp {
  private server?: Server;
  private actors = new Map<string, string>();
  private base = "";
  private pending = 0;
  constructor(
    private tools: (actor: string) => SubagentTool[],
    private call: (actor: string, name: string, args: unknown) => Promise<unknown>,
  ) {}
  async open() {
    this.server = createServer(async (request, response) => {
      const actor = this.actors.get(request.url || "");
      if (request.headers.host !== new URL(this.base).host || actor === undefined || request.headers.origin) {
        response.writeHead(403).end(); return;
      }
      if (request.method !== "POST") { response.writeHead(405, { Allow: "POST" }).end(); return; }
      if (this.pending >= 32) { response.writeHead(429).end(); return; }
      this.pending++;
      let id: string | number | null = null;
      const reply = (value: unknown) => {
        if (!response.destroyed) response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
      };
      try {
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > 1024 * 1024) { response.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (this.actors.get(request.url || "") !== actor) { response.writeHead(403).end(); return; }
        if (!message || Array.isArray(message) || message.jsonrpc !== "2.0") throw Error("Invalid JSON-RPC request");
        id = message.id ?? null;
        if (message.id === undefined) { response.writeHead(204).end(); return; }
        let result: unknown;
        if (message.method === "initialize") result = {
          protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18"].includes(message.params?.protocolVersion)
            ? message.params.protocolVersion : "2025-03-26",
          capabilities: { tools: {} }, serverInfo: { name: "codex-relay-subagents", version: "1.0.0" },
        };
        else if (message.method === "ping") result = {};
        else if (message.method === "tools/list") result = { tools: this.tools(actor) };
        else if (message.method === "tools/call") {
          const name = message.params?.name;
          try {
            if (!this.tools(actor).some(tool => tool.name === name)) throw new SubagentToolError("TOOL_NOT_AVAILABLE", "Tool is not available to this agent", `Available tools: ${this.tools(actor).map(tool => tool.name).join(", ")}. Only the main agent may manage the team.`);
            const value = await this.call(actor, name, message.params?.arguments ?? {});
            result = { content: [{ type: "text", text: JSON.stringify(value ?? null) }] };
          } catch (error) {
            const failure = { error: subagentToolFailure(error) };
            result = { isError: true, structuredContent: failure, content: [{ type: "text", text: JSON.stringify(failure) }] };
          }
        } else {
          reply({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }); return;
        }
        reply({ jsonrpc: "2.0", id, result });
      } catch {
        reply({ jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid request" } });
      } finally { this.pending--; }
    });
    this.server.requestTimeout = 65000;
    this.server.headersTimeout = 10000;
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(0, "127.0.0.1", () => { this.server!.off("error", reject); resolve(); });
    });
    const address = this.server.address();
    if (!address || typeof address === "string") throw Error("Cannot open subagent tool server");
    this.base = `http://127.0.0.1:${address.port}`;
  }
  config(actor: string): Record<string, unknown> {
    if (!this.server?.listening) throw Error("Subagent tool server is closed");
    this.revoke(actor);
    const route = `/mcp/${randomBytes(32).toString("hex")}`;
    this.actors.set(route, actor);
    return {
      "features.multi_agent": false,
      "agents.enabled": false,
      "mcp_servers.relay_subagents": {
        url: this.base + route, required: true, tool_timeout_sec: 65,
        default_tools_approval_mode: "approve",
      },
    };
  }
  revoke(actor: string) {
    for (const [route, owner] of this.actors) if (owner === actor) this.actors.delete(route);
  }
  async close() {
    this.actors.clear();
    if (!this.server) return;
    const server = this.server;
    this.server = undefined;
    const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
  }
}
