import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { HarnessError } from "../src/launcher.js";
import { startServer } from "../src/test-server.js";
import type { TestServer } from "../src/test-server.js";

async function withServer(
  options: Parameters<typeof startServer>[0],
  body: (srv: TestServer) => Promise<void>,
): Promise<void> {
  const srv = await startServer(options);
  try {
    await body(srv);
  } finally {
    await srv.stop();
  }
}

async function throttle(srv: TestServer): Promise<void> {
  const s = await srv.connect();
  for (const text of ["look", "look", "look"]) s.command(text).catch(() => {});
  await s.waitFor((m) => m.muddown.includes("too quickly"));
  await s.close();
}

describe("TestServer", () => {
  it("connects a seeded character by ticket", async () => {
    await withServer({ auth: true }, async (srv) => {
      const hero = srv.seedCharacter({ name: "Testhero", characterClass: "rogue" });
      const s = await srv.connect({ as: hero });
      expect(s.messages[0]?.muddown).toContain("Testhero");
    });
  });

  it("refuses to seed without auth", async () => {
    await withServer({}, async (srv) => {
      expect(() => srv.seedCharacter({ name: "Nope" })).toThrow(HarnessError);
      expect(() => srv.seedCharacter({ name: "Nope" })).toThrow(/auth: true/);
    });
  });

  it("keeps character state across restart()", async () => {
    await withServer({ auth: true }, async (srv) => {
      const hero = srv.seedCharacter({ name: "Walker" });
      const s = await srv.connect({ as: hero });
      await s.command("go north");
      await srv.restart();
      const again = await srv.connect({ as: hero });
      expect(again.messages.find((m) => m.type === "room")?.muddown).toContain('id="iron-gate"');
    });
  });

  it("takeProblems returns undeclared stderr and drains", async () => {
    await withServer({ rateLimit: { burst: 1, refill: 1 } }, async (srv) => {
      await throttle(srv);
      expect(srv.takeProblems().some((l) => l.includes("[rate-limit]"))).toBe(true);
      expect(srv.takeProblems()).toEqual([]);
    });
  });

  it("expectError removes a declared line", async () => {
    await withServer({ rateLimit: { burst: 1, refill: 1 } }, async (srv) => {
      const arrived = srv.expectError(/\[rate-limit\]/);
      await throttle(srv);
      await arrived;
      expect(srv.takeProblems()).toEqual([]);
    });
  });

  it("expectError resolves once the provoked line arrives", async () => {
    await withServer({ rateLimit: { burst: 1, refill: 1 } }, async (srv) => {
      const arrived = srv.expectError(/\[rate-limit\]/);
      await throttle(srv);
      await expect(arrived).resolves.toBeUndefined();
      expect(srv.stderrTail().some((l) => l.includes("[rate-limit]"))).toBe(true);
      expect(srv.takeProblems()).toEqual([]);
    });
  });

  it("expectError rejects when the server exits before a match", async () => {
    const srv = await startServer();
    const arrived = srv.expectError(/never written/);
    process.kill(srv.pid, "SIGTERM");
    const code = await srv.exited;
    await expect(arrived).rejects.toThrow(HarnessError);
    await expect(arrived).rejects.toThrow(`code ${code}`);
    await expect(srv.stop()).rejects.toThrow(/exited on its own/);
  });

  it("an un-awaited expectError causes no unhandled rejection at stop()", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const srv = await startServer();
      srv.expectError(/never written/);
      await srv.stop();
      // Node reports unhandled rejections after the microtask queue drains; give it one macrotask turn.
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("stop() rejects when problems remain", async () => {
    const srv = await startServer({ rateLimit: { burst: 1, refill: 1 } });
    await throttle(srv);
    await expect(srv.stop()).rejects.toThrow(/rate-limit/);
  });

  it("stop() removes the temp directory", async () => {
    const srv = await startServer();
    const dir = dirname(srv.dbPath);
    expect(existsSync(dir)).toBe(true);
    await srv.stop();
    expect(existsSync(dir)).toBe(false);
  });
});
