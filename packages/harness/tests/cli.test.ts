import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";

const cli = join(dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");

interface Done {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], env: Record<string, string> = {}): { child: ChildProcess; done: Promise<Done> } {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (d: Buffer) => (stdout += d.toString()));
  child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
  const done = new Promise<Done>((resolve) =>
    child.on("close", (code) => resolve({ code, stdout, stderr })),
  );
  return { child, done };
}

interface Served {
  httpUrl: string;
  wsUrl: string;
  dbPath: string;
  pid: number;
  mcpEnv: { MUDDOWN_SERVER_URL: string };
}

function isServed(v: unknown): v is Served {
  return (
    typeof v === "object" &&
    v !== null &&
    "httpUrl" in v &&
    typeof v.httpUrl === "string" &&
    "wsUrl" in v &&
    typeof v.wsUrl === "string" &&
    "dbPath" in v &&
    typeof v.dbPath === "string" &&
    "pid" in v &&
    typeof v.pid === "number" &&
    "mcpEnv" in v &&
    typeof v.mcpEnv === "object" &&
    v.mcpEnv !== null &&
    "MUDDOWN_SERVER_URL" in v.mcpEnv &&
    typeof v.mcpEnv.MUDDOWN_SERVER_URL === "string"
  );
}

const running: ChildProcess[] = [];
afterEach(() => {
  for (const c of running.splice(0)) c.kill("SIGKILL");
});

function firstLine(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = "";
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString();
      const i = buf.indexOf("\n");
      if (i >= 0) resolve(buf.slice(0, i));
    });
    child.on("close", () => reject(new Error(`exited before printing a line: ${buf}`)));
  });
}

async function serve(): Promise<{ child: ChildProcess; done: Promise<Done>; info: Served }> {
  const { child, done } = run(["serve"]);
  running.push(child);
  const info: unknown = JSON.parse(await firstLine(child));
  if (!isServed(info)) throw new Error(`serve printed an unexpected line: ${JSON.stringify(info)}`);
  return { child, done, info };
}

async function waitUntilGone(pid: number): Promise<void> {
  const end = Date.now() + 2000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    if (Date.now() > end) throw new Error(`pid ${pid} still alive after 2s`);
    await new Promise((r) => setImmediate(r));
  }
}

describe("muddown-harness CLI", () => {
  it("serve prints one JSON line and exits 0 on SIGTERM", async () => {
    const { child, done, info } = await serve();
    expect((await fetch(`${info.httpUrl}/health`)).status).toBe(200);
    expect(info.mcpEnv.MUDDOWN_SERVER_URL).toBe(info.wsUrl);
    child.kill("SIGTERM");
    const result = await done;
    expect(result.code).toBe(0);
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
    await waitUntilGone(info.pid);
  });

  it("serve survives a second signal while stopping", async () => {
    const { child, done, info } = await serve();
    child.kill("SIGTERM");
    child.kill("SIGINT");
    expect((await done).code).toBe(0);
    await waitUntilGone(info.pid);
  });

  it("serve exits 1 when the server dies", async () => {
    const { done, info } = await serve();
    process.kill(info.pid, "SIGKILL");
    const result = await done;
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Server exited unexpectedly");
  });

  it("exits 2 with usage on an unknown flag", async () => {
    const result = await run(["serve", "--bogus"]).done;
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Usage");
  });

  it("play prints replies and exits 0", async () => {
    const { child, done: served, info } = await serve();
    const play = await run(["play", "--url", info.wsUrl, "look", "inventory"]).done;
    expect(play.code).toBe(0);
    expect(play.stdout).toContain(":::room");
    expect(play.stdout).toContain('type="inventory"');
    child.kill("SIGTERM");
    await served;
  });

  it("play exits 0 when the last command is quit", async () => {
    const { child, done: served, info } = await serve();
    const play = await run(["play", "--url", info.wsUrl, "look", "quit"]).done;
    expect(play.code).toBe(0);
    expect(play.stdout).toContain("Farewell");
    child.kill("SIGTERM");
    await served;
  });

  it("play exits 1 when the connection closes before the remaining commands", async () => {
    const { child, done: served, info } = await serve();
    const play = await run(["play", "--url", info.wsUrl, "quit", "look"]).done;
    expect(play.code).toBe(1);
    expect(play.stderr).toContain('Connection closed (code 4001) before "quit" was acknowledged');
    child.kill("SIGTERM");
    await served;
  });

  it("play exits 1 when quit is answered by an abnormal close", async () => {
    const wss = new WebSocketServer({ port: 0 });
    await new Promise((r) => wss.once("listening", r));
    const addr = wss.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    wss.on("connection", (ws) => {
      ws.send(
        JSON.stringify({
          v: 1,
          id: "r",
          type: "system",
          timestamp: new Date().toISOString(),
          muddown: "",
          meta: { ready: true },
        }),
      );
      ws.on("message", () => ws.close(1001));
    });
    try {
      const play = await run(["play", "--url", `ws://localhost:${port}`, "quit"]).done;
      expect(play.code).toBe(1);
      expect(play.stderr).toContain('Connection closed (code 1001) before "quit" was acknowledged');
    } finally {
      await new Promise((r) => wss.close(r));
    }
  });

  it("play exits 1 when the url is unreachable", async () => {
    const result = await run(["play", "--url", "ws://localhost:1", "look"]).done;
    expect(result.code).toBe(1);
    expect(result.stderr).not.toBe("");
  });

  it("relay exits 2 with usage when --target is missing or malformed, or --port is invalid", async () => {
    const bad = [
      ["relay"],
      ["relay", "--target", "nohost"],
      ["relay", "--target", "h:0"],
      ["relay", "--target", "h:70000"],
      ["relay", "--target", "h:23", "--port", "x"],
      ["relay", "--target", "fe80::1"],
      ["relay", "--target", "[foo:23"],
      ["relay", "--target", "]x[:23"],
      ["relay", "--target", "[::1]"],
    ];
    for (const args of bad) {
      const result = await run(args).done;
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("Usage");
    }
  });

  it("relay prints one JSON line and exits 0 on SIGTERM", async () => {
    const { child, done } = run(["relay", "--target", "localhost:1"]);
    running.push(child);
    const line: unknown = JSON.parse(await firstLine(child));
    expect(line).toMatchObject({ wsUrl: expect.stringMatching(/^ws:\/\/localhost:\d+$/) });
    child.kill("SIGTERM");
    const result = await done;
    expect(result.code).toBe(0);
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
  });

  it("relay accepts a bracketed IPv6 target", async () => {
    const { child, done } = run(["relay", "--target", "[::1]:4000"]);
    running.push(child);
    const line: unknown = JSON.parse(await firstLine(child));
    expect(line).toMatchObject({ wsUrl: expect.stringMatching(/^ws:\/\/localhost:\d+$/) });
    child.kill("SIGTERM");
    expect((await done).code).toBe(0);
  });

  it("stub --script links prints its ws address and plays the links demonstration", async () => {
    const { child, done } = run(["stub", "--script", "links"]);
    running.push(child);
    const line: unknown = JSON.parse(await firstLine(child));
    expect(line).toMatchObject({ wsUrl: expect.stringMatching(/^ws:\/\/localhost:\d+$/) });
    const wsUrl = typeof line === "object" && line !== null && "wsUrl" in line ? String(line.wsUrl) : "";
    const ws = new WebSocket(wsUrl, ["telnet"]);
    ws.binaryType = "arraybuffer";
    let text = "";
    ws.addEventListener("message", (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(event.data);
      text += Buffer.from(bytes).toString("latin1");
      if (bytes[0] === 255 && bytes[1] === 253 && bytes[2] === 39) ws.send(Uint8Array.from([255, 251, 39]));
    });
    const end = Date.now() + 5000;
    while (!text.includes("Hostile") && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    ws.close();
    expect(text).toContain("\x1b]8;;send:look");
    expect(text).toContain("javascript:alert(1)");
    child.kill("SIGTERM");
    expect((await done).code).toBe(0);
  });

  it("stub prints a failed expect to stderr while it runs", async () => {
    const { child, done } = run(["stub", "--script", "links"]);
    running.push(child);
    const line: unknown = JSON.parse(await firstLine(child));
    const wsUrl = typeof line === "object" && line !== null && "wsUrl" in line ? String(line.wsUrl) : "";
    let stderr = "";
    child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
    // The client never answers the game's DO NEW-ENVIRON, so the script's first expect fails.
    const ws = new WebSocket(wsUrl, ["telnet"]);
    const end = Date.now() + 6000;
    while (!stderr.includes("expected") && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    ws.close();
    expect(stderr).toMatch(/connection 1, step 1: expected "\\xff\\xfb'" within 2000 ms/);
    child.kill("SIGTERM");
    expect((await done).code).toBe(0);
  }, 10_000);

  it("stub exits 2 with usage when --script is missing or unknown", async () => {
    for (const args of [["stub"], ["stub", "--script", "nope"]]) {
      const result = await run(args).done;
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("Usage");
    }
  });

  it("exits 2 with usage on an unknown subcommand", async () => {
    const result = await run(["frobnicate"]).done;
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Usage");
  });

  it("exits 2 naming the build command when the server build is missing", async () => {
    const result = await run(["serve"], { MUDDOWN_HARNESS_SERVER_ENTRY: "/nonexistent/index.js" }).done;
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("npx turbo run build --filter=@muddown/server");
  });
});
