import net from "node:net";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { EventEmitter, once } from "node:events";
import readline from "node:readline";
import { afterEach, expect, it, vi } from "vitest";
import { startCommandServer, pipeName } from "../src/main/ipc-server";

// This Linux container denies AF_UNIX sockets. Exercise the actual JSONL protocol
// over a test-only loopback transport; Windows named pipes remain an acceptance check.
vi.mock("node:net", async (original) => {
  const actual = await original<typeof import("node:net")>();
  const actualNet = (actual as any).default ?? actual;
  return {
    ...actual,
    default: {
      ...actualNet,
      createServer: (...args: any[]) => {
        const server = (actualNet.createServer as any)(...args) as net.Server;
        const listen = server.listen.bind(server);
        server.listen = ((_endpoint: string, callback?: () => void) =>
          listen(0, "127.0.0.1", callback)) as typeof server.listen;
        return server;
      },
    },
  };
});
const originalChmod = fs.chmod.bind(fs);
vi.spyOn(fs, "chmod").mockImplementation((file, mode) =>
  String(file).endsWith("relay.sock")
    ? Promise.resolve()
    : originalChmod(file, mode),
);
afterEach(() => vi.clearAllMocks());
const portOf = (server: net.Server) =>
  (server.address() as net.AddressInfo).port;
const cleanup = async (server: net.Server, root: string) => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(root, { recursive: true, force: true });
};

it("CLI watch reports a lost supervisor connection as non-success", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-ipc-"));
  await fs.writeFile(path.join(root, "ipc-token"), "synthetic");
  const server = net.createServer((socket) =>
    socket.once("data", () => socket.end()),
  );
  server.listen(pipeName(root));
  await once(server, "listening");
  try {
    const child = spawn(
      process.execPath,
      [
        "--require",
        path.join(process.cwd(), "tests/fixtures/pipe-over-tcp.cjs"),
        path.join(process.cwd(), "scripts/relay.cjs"),
        "watch",
        "--no-reconnect",
        "--id",
        "job",
        "--data-dir",
        root,
      ],
      {
        env: { ...process.env, RELAY_TEST_PORT: String(portOf(server)) },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const [code] = await once(child, "close");
    expect(code).toBe(1);
    expect(stderr).toContain("不能视为任务完成");
  } finally {
    await cleanup(server, root);
  }
});

it("local command server rejects wrong authentication and sends watch updates", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-ipc-"));
  const fake: any = new EventEmitter();
  fake.snapshot = () => ({ jobs: [], logs: [], approvals: [] });
  let calls = 0;
  const server = await startCommandServer(root, fake, async () => {
    calls++;
    return { ok: true };
  });
  const sockets: net.Socket[] = [];
  const connect = () => {
    const socket = net.createConnection({
      port: portOf(server),
      host: "127.0.0.1",
    });
    sockets.push(socket);
    return socket;
  };
  try {
    const bad = connect();
    bad.write(
      JSON.stringify({ token: "wrong", id: 1, command: "snapshot" }) + "\n",
    );
    await once(bad, "close");
    expect(calls).toBe(0);
    const good = connect();
    const lines = readline.createInterface({ input: good });
    const token = await fs.readFile(path.join(root, "ipc-token"), "utf8");
    const first = once(lines, "line");
    good.write(JSON.stringify({ token, id: 2, command: "watch" }) + "\n");
    expect(JSON.parse((await first)[0]).result.jobs).toEqual([]);
    const next = once(lines, "line");
    fake.emit("snapshot", { jobs: [{ state: "waiting" }] });
    expect(JSON.parse((await next)[0]).data.jobs[0].state).toBe("waiting");
    good.destroy();
    await once(good, "close");
    // The peer close is observed on a later event-loop turn.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.listenerCount("snapshot")).toBe(0);
  } finally {
    for (const socket of sockets) socket.destroy();
    await cleanup(server, root);
  }
});

it("disconnects a pipelined command flood instead of growing an unbounded promise queue", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-ipc-flood-"));
  const fake: any = new EventEmitter();
  fake.snapshot = () => ({ jobs: [] });
  const command = vi.fn(async () => ({}));
  const server = await startCommandServer(root, fake, command);
  const socket = net.createConnection({
    port: portOf(server),
    host: "127.0.0.1",
  });
  socket.on("error", () => {});
  try {
    const token = await fs.readFile(path.join(root, "ipc-token"), "utf8");
    const closed = new Promise<void>((r) => socket.once("close", () => r()));
    socket.write(
      Array.from(
        { length: 100 },
        (_, id) => JSON.stringify({ token, id, command: "snapshot" }) + "\n",
      ).join(""),
    );
    await closed;
    expect(command).not.toHaveBeenCalled();
  } finally {
    socket.destroy();
    await cleanup(server, root);
  }
});
it("CLI attaches only after process inspection and explicit stop authorization", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-attach-cli-"));
  const fake: any = new EventEmitter();
  fake.snapshot = () => ({
    jobs: [{ id: "adopted", state: "completed" }],
    logs: [],
    approvals: [],
  });
  const command = vi.fn(async (name: string, args: any) => {
    if (name === "session.scan")
      return {
        candidates: [{ id: "preview", threadId: "selected" }],
        warnings: [],
      };
    if (name === "session.inspect")
      return {
        candidate: { id: "preview" },
        processes: [
          { pid: 123, executable: "codex.exe", title: "selected instance" },
        ],
        canHandoff: true,
      };
    if (name === "session.attach") return { id: "adopted" };
    throw Error("unexpected command");
  });
  const server = await startCommandServer(root, fake, command);
  const run = async (allow: boolean) => {
    const child = spawn(
      process.execPath,
      [
        "--require",
        path.join(process.cwd(), "tests/fixtures/pipe-over-tcp.cjs"),
        path.join(process.cwd(), "scripts/relay.cjs"),
        "attach",
        "--session",
        "selected",
        "--data-dir",
        root,
        ...(allow ? ["--allow-stop"] : []),
      ],
      {
        env: { ...process.env, RELAY_TEST_PORT: String(portOf(server)) },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.resume();
    child.stderr.resume();
    return (await once(child, "close"))[0];
  };
  try {
    expect(await run(false)).toBe(2);
    expect(command.mock.calls.some(([name]) => name === "session.attach")).toBe(
      false,
    );
    command.mockClear();
    expect(await run(true)).toBe(0);
    expect(command).toHaveBeenCalledWith("session.attach", {
      id: "preview",
      mode: "cli",
      strategy: "quota",
      allowStop: true,
    });
  } finally {
    await cleanup(server, root);
  }
});

it.each(["watch", "run"])(
  "CLI %s reconnects with a rotated token and never replays creation during automatic recovery",
  async (operation) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-reconnect-"));
    await fs.writeFile(path.join(root, "ipc-token"), "first-token");
    const commands: string[] = [],
      tokens: string[] = [],
      sockets: net.Socket[] = [];
    let watches = 0;
    const server = net.createServer((socket) => {
      sockets.push(socket);
      readline.createInterface({ input: socket }).on("line", (line) => {
        const message = JSON.parse(line);
        commands.push(message.command);
        tokens.push(message.token);
        if (message.command === "job.add")
          socket.write(
            JSON.stringify({ id: message.id, result: { id: "job" } }) + "\n",
          );
        else if (message.command === "watch") {
          watches++;
          const snapshot = {
            jobs: [
              {
                id: "job",
                state: watches === 1 ? "needs_attention" : "completed",
                ...(watches === 1
                  ? {
                      autoRecovery: {
                        reason: "process",
                        attempt: 1,
                        nextAttemptAt: Date.now(),
                      },
                    }
                  : {}),
                prompt: "PRIVATE PROMPT",
              },
            ],
            logs: [],
            approvals: [],
            accounts: [{ accessToken: "PRIVATE SECRET" }],
          };
          socket.write(
            JSON.stringify({ id: message.id, result: snapshot }) + "\n",
          );
          if (watches === 1)
            void fs
              .writeFile(path.join(root, "ipc-token"), "second-token")
              .then(() => socket.end());
        }
      });
    });
    server.listen(pipeName(root));
    await once(server, "listening");
    const child = spawn(
      process.execPath,
      [
        "--require",
        path.join(process.cwd(), "tests/fixtures/pipe-over-tcp.cjs"),
        path.join(process.cwd(), "scripts/relay.cjs"),
        operation,
        "--id",
        "job",
        "--json",
        "--prompt",
        "synthetic",
        "--data-dir",
        root,
      ],
      {
        env: { ...process.env, RELAY_TEST_PORT: String(portOf(server)) },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
    try {
      expect((await once(child, "close"))[0]).toBe(0);
      expect(commands).toEqual(
        operation === "run"
          ? ["job.add", "watch", "watch"]
          : ["watch", "watch"],
      );
      expect(tokens.at(-1)).toBe("second-token");
      const events = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(events[0].tasks[0].recovering).toBe(true);
      expect(events.at(-1).tasks[0].state).toBe("completed");
      expect(stdout).not.toContain("PRIVATE");
      expect(stderr).toContain("自动重连");
    } finally {
      clearTimeout(timer);
      child.kill();
      sockets.forEach((s) => s.destroy());
      await cleanup(server, root);
    }
  },
  12000,
);

it("CLI does not replay an unacknowledged task creation after disconnect", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "relay-uncertain-create-"),
  );
  await fs.writeFile(path.join(root, "ipc-token"), "synthetic");
  const commands: string[] = [];
  const server = net.createServer((socket) =>
    socket.once("data", (line) => {
      commands.push(JSON.parse(line.toString()).command);
      socket.end();
    }),
  );
  server.listen(pipeName(root));
  await once(server, "listening");
  const child = spawn(
    process.execPath,
    [
      "--require",
      path.join(process.cwd(), "tests/fixtures/pipe-over-tcp.cjs"),
      path.join(process.cwd(), "scripts/relay.cjs"),
      "run",
      "--prompt",
      "synthetic",
      "--data-dir",
      root,
    ],
    {
      env: { ...process.env, RELAY_TEST_PORT: String(portOf(server)) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.resume();
  child.stderr.resume();
  try {
    expect((await once(child, "close"))[0]).toBe(1);
    expect(commands).toEqual(["job.add"]);
  } finally {
    child.kill();
    await cleanup(server, root);
  }
});

it("allows authenticated report requests but keeps native file dialogs unavailable to CLI", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-report-ipc-"));
  const fake: any = new EventEmitter(); fake.snapshot = () => ({jobs:[]});
  const command = vi.fn(async () => ({schemaVersion:1}));
  const server = await startCommandServer(root, fake, command);
  const socket = net.createConnection({port: portOf(server), host:"127.0.0.1"});
  const lines = readline.createInterface({input: socket});
  try {
    const token = await fs.readFile(path.join(root,"ipc-token"),"utf8");
    let reply = once(lines,"line");
    socket.write(JSON.stringify({token,id:1,command:"job.report",args:"task"})+"\n");
    expect(JSON.parse((await reply)[0]).result.schemaVersion).toBe(1);
    reply = once(lines,"line");
    socket.write(JSON.stringify({id:2,command:"job.report.save",args:"task"})+"\n");
    expect(JSON.parse((await reply)[0]).error).toMatch("not allowed");
    expect(command).toHaveBeenCalledTimes(1);
  } finally { lines.close(); socket.destroy(); await cleanup(server,root); }
});
