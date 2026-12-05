import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { launchServer } from "../src/launcher.js";
import type { ServerProcess } from "../src/launcher.js";
import { connectSession, withTicket } from "../src/session.js";
import type { Session } from "../src/session.js";

let dir: string;
let server: ServerProcess;
const open: Session[] = [];

async function connect(): Promise<Session> {
  const s = await connectSession(server.wsUrl);
  open.push(s);
  return s;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "muddown-session-"));
  server = await launchServer(dir);
});

afterAll(async () => {
  await Promise.all(open.map((s) => s.close()));
  await server.stop();
  await rm(dir, { recursive: true, force: true });
});

describe("Session", () => {
  it("connects as a guest and stops at the ready envelope", async () => {
    const s = await connect();
    expect(s.messages.map((m) => m.type)).toEqual(["system", "room", "system"]);
    expect(s.messages[0]?.muddown).toContain("Welcome to Northkeep");
    expect(s.messages[2]?.meta).toMatchObject({ ready: true });
  });

  it("returns exactly the replies to a command", async () => {
    const s = await connect();
    const r = await s.command("inventory");
    expect(r.replies).toHaveLength(1);
    expect(r.text).toContain('type="inventory"');
    expect(r.envelopes.at(-1)?.meta).toMatchObject({ commandDone: true });
    expect(r.closed).toBe(false);
  });

  it("collects every envelope of a multi-envelope reply", async () => {
    const s = await connect();
    const r = await s.command("go north");
    expect(r.replies.map((m) => m.type)).toEqual(["room", "dialogue"]);
  });

  it("acks an unknown command", async () => {
    const s = await connect();
    const r = await s.command("frobnicate");
    expect(r.text).toContain("Unknown command");
    expect(r.envelopes.at(-1)?.meta).toMatchObject({ commandDone: true });
  });

  it("matches the ack by id when another player's broadcast interleaves", async () => {
    const a = await connect();
    const b = await connect();
    const [ra, rb] = await Promise.all([a.command("say hello"), b.command("look")]);
    expect(ra.closed).toBe(false);
    expect(rb.closed).toBe(false);
    expect(rb.replies.some((m) => m.type === "room")).toBe(true);
    expect(rb.envelopes.at(-1)?.meta).toMatchObject({ commandDone: true });
    if (!rb.envelopes.some((m) => m.muddown.includes("hello"))) {
      await b.waitFor((m) => m.muddown.includes("hello"));
    }
  });

  it("excludes only its own ack from replies when commands overlap", async () => {
    const s = await connect();
    const [r1, r2] = await Promise.all([s.command("look"), s.command("inventory")]);
    for (const r of [r1, r2]) {
      const ack = r.envelopes.at(-1);
      expect(ack?.meta).toMatchObject({ commandDone: true });
      expect(r.replies).not.toContain(ack);
      expect(r.replies.length).toBeGreaterThan(0);
    }
    const id1 = r1.envelopes.at(-1)?.meta?.commandId;
    expect(r2.envelopes.concat(r1.envelopes).some((m) => m.meta?.commandId !== id1 && m.meta?.commandDone)).toBe(true);
  });

  it("waitFor sees an envelope that arrived before it was called", async () => {
    const a = await connect();
    const b = await connect();
    await a.command("say earlybird");
    await vi.waitUntil(() => b.messages.some((m) => m.muddown.includes("earlybird")));
    const m = await b.waitFor((e) => e.muddown.includes("earlybird"), { timeout: 200 });
    expect(m.muddown).toContain("earlybird");
  });

  it("command() leaves an envelope that arrived before it for waitFor", async () => {
    const a = await connect();
    const b = await connect();
    await a.command("say beforelook");
    await vi.waitUntil(() => b.messages.some((m) => m.muddown.includes("beforelook")));
    const r = await b.command("look");
    expect(r.envelopes.some((m) => m.muddown.includes("beforelook"))).toBe(false);
    const m = await b.waitFor((e) => e.muddown.includes("beforelook"), { timeout: 500 });
    expect(m.muddown).toContain("beforelook");
  });

  it("waitFor does not match an envelope twice or one claimed by command()", async () => {
    const a = await connect();
    const b = await connect();
    await a.command("say twice");
    await b.waitFor((e) => e.muddown.includes("twice"));
    await expect(b.waitFor((e) => e.muddown.includes("twice"), { timeout: 200 })).rejects.toThrow(/Timed out/);
    const r = await b.command("look");
    const room = r.replies.find((m) => m.type === "room");
    expect(room).toBeDefined();
    await expect(b.waitFor((e) => e === room, { timeout: 200 })).rejects.toThrow(/Timed out/);
  });

  it("waitFor rejects on timeout with a count of envelopes seen", async () => {
    const s = await connect();
    await expect(s.waitFor(() => false, { timeout: 200 })).rejects.toThrow(/waitFor.*0 envelopes/);
  });

  it("resolves closed: true when quit closes the connection", async () => {
    const s = await connect();
    const r = await s.command("quit");
    expect(r.closed).toBe(true);
    expect(r.text).toContain("Farewell");
    expect(s.closeCode).toBe(4001);
  });

  it("rejects at once when the server dies mid-command", async () => {
    const ownDir = await mkdtemp(join(tmpdir(), "muddown-session-die-"));
    const own = await launchServer(ownDir);
    try {
      const s = await connectSession(own.wsUrl, {
        serverExited: own.exited,
        serverTail: () => own.stderr.tail(10),
      });
      const started = Date.now();
      const outcome = (p: Promise<unknown>) =>
        p.then(
          () => "resolved",
          (e: unknown) => String(e),
        );
      const inFlight = outcome(s.command("look"));
      const waiting = outcome(s.waitFor(() => false));
      process.kill(own.pid, "SIGKILL");
      const afterKill = outcome(s.command("look"));
      expect(await inFlight).toMatch(/Server exited with code/);
      expect(await afterKill).toMatch(/Server exited with code/);
      expect(await waiting).toMatch(/Server exited with code/);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await own.exited;
      await rm(ownDir, { recursive: true, force: true });
    }
  });

  it("waitFor returns an envelope that arrived before the server exited", async () => {
    const ownDir = await mkdtemp(join(tmpdir(), "muddown-session-exit-"));
    const own = await launchServer(ownDir);
    try {
      const opts = { serverExited: own.exited, serverTail: () => own.stderr.tail(10) };
      const a = await connectSession(own.wsUrl, opts);
      const b = await connectSession(own.wsUrl, opts);
      await a.command("say lastwords");
      await vi.waitUntil(() => b.messages.some((m) => m.muddown.includes("lastwords")));
      process.kill(own.pid, "SIGKILL");
      await own.exited;
      const m = await b.waitFor((e) => e.muddown.includes("lastwords"));
      expect(m.muddown).toContain("lastwords");
      await expect(b.waitFor(() => false)).rejects.toThrow(/Server exited with code/);
    } finally {
      await own.exited;
      await rm(ownDir, { recursive: true, force: true });
    }
  });

  it("names the ready marker when connect times out", async () => {
    const wss = new WebSocketServer({ port: 0 });
    await new Promise((r) => wss.once("listening", r));
    const addr = wss.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    try {
      await expect(connectSession(`ws://localhost:${port}`, { timeout: 200 })).rejects.toThrow(
        /waiting for the meta\.ready connect marker/,
      );
    } finally {
      await new Promise((r) => wss.close(r));
    }
  });

  it("reports an invalid envelope through onProblem and fails the next command", async () => {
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
      ws.send("{oops");
    });
    const problems: string[] = [];
    try {
      const s = await connectSession(`ws://localhost:${port}`, {
        onProblem: (p) => problems.push(p),
      });
      await expect(s.command("look", { timeout: 1000 })).rejects.toThrow(/Invalid envelope/);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/Invalid envelope/);
      expect(s.messages).toHaveLength(1);
      await s.close();
    } finally {
      await new Promise((r) => wss.close(r));
    }
  });

  it("close() terminates a socket whose peer never answers the close handshake", async () => {
    const wss = new WebSocketServer({ port: 0 });
    await new Promise((r) => wss.once("listening", r));
    const addr = wss.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    wss.on("connection", (ws) => {
      ws.on("error", () => undefined);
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
      // Stop reading, so the client's close frame is never answered.
      ws.pause();
    });
    try {
      const s = await connectSession(`ws://localhost:${port}`);
      const started = Date.now();
      await s.close();
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      for (const c of wss.clients) c.terminate();
      await new Promise((r) => wss.close(r));
    }
  });
});

describe("withTicket", () => {
  it("adds the ticket to a bare url", () => {
    expect(withTicket("ws://localhost:3300", "abc")).toBe("ws://localhost:3300/?ticket=abc");
  });

  it("keeps an existing query and encodes the ticket", () => {
    const url = new URL(withTicket("ws://localhost:3300/play?room=1", "a b&c"));
    expect(url.searchParams.get("room")).toBe("1");
    expect(url.searchParams.get("ticket")).toBe("a b&c");
  });
});
