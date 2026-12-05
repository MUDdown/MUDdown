import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HarnessError, launchServer, resolveServerEntry } from "../src/launcher.js";

async function withDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "muddown-launcher-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("launchServer", () => {
  it("boots on a free port and answers /health", () =>
    withDir(async (dir) => {
      const s = await launchServer(dir);
      try {
        const r = await fetch(s.httpUrl + "/health");
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ status: "ok", players: 0 });
        expect(s.httpUrl).not.toContain(":3300");
        expect(s.wsUrl).toMatch(/^ws:\/\/localhost:\d+$/);
      } finally {
        await s.stop();
      }
    }));

  it("writes its database inside dataDir", () =>
    withDir(async (dir) => {
      const s = await launchServer(dir);
      try {
        expect(s.dbPath).toBe(join(dir, "game.sqlite"));
        expect(existsSync(join(dir, "game.sqlite"))).toBe(true);
      } finally {
        await s.stop();
      }
    }));

  it("runs two servers side by side on different ports", () =>
    withDir(async (dirA) =>
      withDir(async (dirB) => {
        const a = await launchServer(dirA);
        const b = await launchServer(dirB);
        try {
          expect(a.httpUrl).not.toBe(b.httpUrl);
          expect((await fetch(a.httpUrl + "/health")).status).toBe(200);
          expect((await fetch(b.httpUrl + "/health")).status).toBe(200);
        } finally {
          await a.stop();
          await b.stop();
        }
      })));

  it("boots silently with auth enabled", () =>
    withDir(async (dir) => {
      const s = await launchServer(dir, { auth: true });
      try {
        expect(s.stderr.takeUnexpected()).toEqual([]);
        expect(s.stderr.unexpectedBootLines()).toEqual([]);
      } finally {
        await s.stop();
      }
    }));

  it("serves /auth/ws-ticket only with auth enabled", () =>
    withDir(async (dirA) =>
      withDir(async (dirB) => {
        const off = await launchServer(dirA);
        const on = await launchServer(dirB, { auth: true });
        try {
          expect((await fetch(off.httpUrl + "/auth/ws-ticket")).status).toBe(404);
          expect((await fetch(on.httpUrl + "/auth/ws-ticket")).status).toBe(401);
        } finally {
          await off.stop();
          await on.stop();
        }
      })));

  it("stop() resolves after a clean exit and exited resolves with 0", () =>
    withDir(async (dir) => {
      const s = await launchServer(dir);
      await s.stop();
      expect(await s.exited).toBe(0);
    }));

  it("stop() rejects when the server already exited on its own, even with code 0", () =>
    withDir(async (dir) => {
      const s = await launchServer(dir);
      process.kill(s.pid, "SIGTERM");
      expect(await s.exited).toBe(0);
      const err = await s.stop().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(HarnessError);
      expect(err instanceof Error ? err.message : String(err)).toMatch(/exited on its own with code 0/);
    }));

  it("rejects with HarnessError when boot writes unexpected stderr", () =>
    withDir(async (dir) => {
      const err = await launchServer(dir, { env: { MUDDOWN_SEED: "abc" } }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(HarnessError);
      expect(err instanceof Error ? err.message : String(err)).toContain("MUDDOWN_SEED");
    }));

  it("rejects with the build command when the entry point is missing", () => {
    expect(() => resolveServerEntry("/nonexistent/index.js")).toThrow(
      /npx turbo run build --filter=@muddown\/server/,
    );
  });

  it("rejects with HarnessError when the data directory does not exist", async () => {
    const err = await launchServer(join(tmpdir(), "muddown-no-such-dir", "x")).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(HarnessError);
    // Give a stray async spawn 'error' event the chance to surface as an unhandled error.
    await new Promise((r) => setTimeout(r, 50));
  });

  it("leaves no server behind when the parent is killed with SIGKILL", async () => {
    const fixture = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "orphan.mjs");
    const child = spawn(process.execPath, [fixture, "hang"], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    const m = await new Promise<RegExpExecArray>((resolve, reject) => {
      child.on("close", () => reject(new Error(`fixture ended early: ${stdout}`)));
      child.stdout.on("data", (c: Buffer) => {
        stdout += c;
        const r = /PID (\d+) DIR (\S+)/.exec(stdout);
        if (r) resolve(r);
      });
    });
    const pid = Number(m[1]);
    const closed = new Promise<void>((r) => child.once("close", () => r()));
    child.kill("SIGKILL");
    await closed;
    try {
      const deadline = Date.now() + 5000;
      await new Promise<void>((resolve, reject) => {
        const poll = (): void => {
          try {
            process.kill(pid, 0);
          } catch (e) {
            if (e instanceof Error && "code" in e && e.code === "ESRCH") return resolve();
          }
          if (Date.now() > deadline) reject(new Error(`server ${pid} still running`));
          else setTimeout(poll, 20);
        };
        poll();
      });
    } finally {
      await rm(m[2], { recursive: true, force: true });
    }
  });

  it("leaves no server behind when the parent exits without stop()", async () => {
    const fixture = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "orphan.mjs");
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [fixture], { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c: Buffer) => (stdout += c));
      child.stderr.on("data", (c: Buffer) => (stderr += c));
      child.on("close", (code) =>
        code === 0 ? resolve(stdout) : reject(new Error(`fixture exited ${code}: ${stderr}`)),
      );
    });
    const m = /PID (\d+) DIR (\S+)/.exec(out);
    if (!m) throw new Error(`fixture printed no pid: ${out}`);
    const pid = Number(m[1]);
    try {
      const deadline = Date.now() + 2000;
      const alive = (): boolean => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (e) {
          return !(e instanceof Error && "code" in e && e.code === "ESRCH");
        }
      };
      await new Promise<void>((resolve, reject) => {
        const poll = (): void => {
          if (!alive()) resolve();
          else if (Date.now() > deadline) reject(new Error(`server ${pid} still running`));
          else setTimeout(poll, 20);
        };
        poll();
      });
    } finally {
      await rm(m[2], { recursive: true, force: true });
    }
  });
});
