import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it, vi } from "vitest";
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

  it("refuses to seed a name twice", async () => {
    await withServer({ auth: true }, async (srv) => {
      srv.seedCharacter({ name: "Twin" });
      expect(() => srv.seedCharacter({ name: "Twin" })).toThrow(HarnessError);
      expect(() => srv.seedCharacter({ name: "twin" })).toThrow("character name twin already seeded");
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

  it("takeProblems reports an expectError pattern that never matched", async () => {
    await withServer({}, async (srv) => {
      void srv.expectError(/never written/g);
      expect(srv.takeProblems()).toEqual(["expected stderr matching /never written/ was never seen"]);
      expect(srv.takeProblems()).toEqual([]);
    });
  });

  it("expectError matches every line with a g-flagged pattern", async () => {
    await withServer({ rateLimit: { burst: 1, refill: 1 } }, async (srv) => {
      const arrived = srv.expectError(/\[rate-limit\]/g);
      await throttle(srv);
      await throttle(srv);
      await arrived;
      await vi.waitUntil(() => srv.stderrTail(50).filter((l) => l.includes("[rate-limit]")).length >= 2);
      expect(srv.takeProblems()).toEqual([]);
    });
  });

  it("an expectError pattern carries over restart()", async () => {
    await withServer({ rateLimit: { burst: 1, refill: 1 } }, async (srv) => {
      const before = srv.expectError(/\[rate-limit\]/);
      await srv.restart();
      await expect(before).rejects.toThrow(/exited with code 0 before stderr matched/);
      await throttle(srv);
      await vi.waitUntil(() => srv.stderrTail().some((l) => l.includes("[rate-limit]")));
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
      await expect(srv.stop()).rejects.toThrow(/never written\/ was never seen/);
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
