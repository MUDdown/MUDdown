import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StderrWatch } from "./stderr-watch.js";

export interface StartServerOptions {
  seed?: number;
  worldDir?: string;
  websiteOrigin?: string;
  auth?: boolean;
  rateLimit?: { burst: number; refill: number };
  /**
   * Extra environment variables for the server. A key the harness sets itself for this launch (PORT,
   * MUDDOWN_DB, MUDDOWN_SEED, RATE_LIMIT_BURST, RATE_LIMIT_REFILL, and MUDDOWN_WORLD_DIR, WEBSITE_ORIGIN
   * or the GITHUB_* auth keys when the matching option is given) throws HarnessError: use the option.
   * PATH may be overridden.
   */
  env?: Record<string, string>;
  bootTimeout?: number;
}

export class HarnessError extends Error {
  override name = "HarnessError";
}

export interface ServerProcess {
  readonly httpUrl: string;
  readonly wsUrl: string;
  readonly dbPath: string;
  readonly pid: number;
  readonly stderr: StderrWatch;
  /** Resolves with the exit code when the process exits for any reason. */
  readonly exited: Promise<number | null>;
  /**
   * SIGTERM, wait for exit; SIGKILL if it has not exited after 5 s. Rejects with HarnessError on a
   * non-zero exit code, on the SIGKILL escalation, or if the process had already exited on its own.
   */
  stop(): Promise<void>;
}

// Preload for the server: when the harness's end of the stdin pipe closes (parent died, even by
// SIGKILL), shut down through the server's normal SIGTERM path.
const LIFELINE_URL =
  "data:text/javascript," +
  encodeURIComponent(
    'process.stdin.on("close", () => process.kill(process.pid, "SIGTERM"));' +
      "process.stdin.unref();" +
      "process.stdin.resume();",
  );

const LISTENING = /listening on http:\/\/localhost:(\d+)\r?\n/;
const STOP_TIMEOUT_MS = 5000;

export function resolveServerEntry(override?: string): string {
  const entry =
    override ??
    process.env.MUDDOWN_HARNESS_SERVER_ENTRY ??
    fileURLToPath(import.meta.resolve("@muddown/server"));
  if (!existsSync(entry)) {
    throw new HarnessError(
      `Server build not found at ${entry}. Run: npx turbo run build --filter=@muddown/server`,
    );
  }
  return resolve(entry);
}

function buildEnv(dbPath: string, options: StartServerOptions): Record<string, string> {
  const rate = options.rateLimit ?? { burst: 1000, refill: 1000 };
  const env: Record<string, string> = {
    PORT: "0",
    MUDDOWN_DB: dbPath,
    MUDDOWN_SEED: String(options.seed ?? 1),
    RATE_LIMIT_BURST: String(rate.burst),
    RATE_LIMIT_REFILL: String(rate.refill),
  };
  if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
  if (options.worldDir !== undefined) env.MUDDOWN_WORLD_DIR = resolve(options.worldDir);
  if (options.websiteOrigin !== undefined) env.WEBSITE_ORIGIN = options.websiteOrigin;
  if (options.auth) {
    env.GITHUB_CLIENT_ID = "harness";
    env.GITHUB_CLIENT_SECRET = "harness";
    env.GITHUB_CALLBACK_URL = "http://localhost/auth/callback";
  }
  for (const key of Object.keys(options.env ?? {})) {
    if (key in env && key !== "PATH") {
      throw new HarnessError(`options.env must not set ${key}: the harness sets it for this launch`);
    }
  }
  return { ...env, ...options.env };
}

/** dataDir is created by the caller and never removed here. */
export async function launchServer(
  dataDir: string,
  options: StartServerOptions = {},
): Promise<ServerProcess> {
  dataDir = resolve(dataDir);
  const entry = resolveServerEntry();
  const dbPath = join(dataDir, "game.sqlite");
  const child = spawn(process.execPath, ["--import", LIFELINE_URL, entry], {
    cwd: dataDir,
    env: buildEnv(dbPath, options),
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stderr = new StderrWatch();
  // Spawn failures arrive as an async 'error' event; this listener is attached before anything can throw.
  let spawnError: Error | undefined;
  const exited = new Promise<number | null>((resolve) => {
    child.once("error", (err) => {
      spawnError = err;
      resolve(null);
    });
    // "close" fires after stdio ends, so all stderr has been pushed.
    child.once("close", (code) => {
      stderr.push("\n");
      resolve(code);
    });
  });
  const spawnDetail = (): string => (spawnError === undefined ? "" : ` (${spawnError.message})`);

  const pid = child.pid;
  if (pid === undefined) {
    await exited;
    throw new HarnessError(`Failed to spawn server process from ${entry} in ${dataDir}${spawnDetail()}`);
  }

  child.stderr.setEncoding("utf8");
  child.stdout.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => stderr.push(chunk));

  const killIfRunning = (): void => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  process.on("exit", killIfRunning);
  void exited.then(() => process.off("exit", killIfRunning));

  const port = await new Promise<number>((resolve, reject) => {
    let stdout = "";
    let settled = false;
    const fail = (reason: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killIfRunning();
      void exited.then(() => {
        reject(new HarnessError(`${reason}\n${stderr.tail(20).join("\n")}`));
      });
    };
    const timer = setTimeout(
      () => fail(`Server did not start listening within ${options.bootTimeout ?? 10_000} ms`),
      options.bootTimeout ?? 10_000,
    );
    child.stdout.on("data", (chunk: string) => {
      if (settled) return;
      stdout += chunk;
      const m = LISTENING.exec(stdout);
      if (!m) return;
      stderr.endBoot();
      const bad = stderr.unexpectedBootLines();
      if (bad.length > 0) {
        fail("Server wrote unexpected output to stderr during boot");
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(Number(m[1]));
    });
    void exited.then((code) => fail(`Server exited during boot with code ${code}${spawnDetail()}`));
  });

  let stopRequested = false;
  return {
    httpUrl: `http://localhost:${port}`,
    wsUrl: `ws://localhost:${port}`,
    dbPath,
    pid,
    stderr,
    exited,
    async stop() {
      const running = child.exitCode === null && child.signalCode === null;
      const exitedOnItsOwn = !stopRequested && !running;
      stopRequested = true;
      let escalated = false;
      let timer: NodeJS.Timeout | undefined;
      if (running) {
        child.kill("SIGTERM");
        timer = setTimeout(() => {
          escalated = true;
          child.kill("SIGKILL");
        }, STOP_TIMEOUT_MS);
      }
      const code = await exited;
      clearTimeout(timer);
      if (escalated) {
        throw new HarnessError(
          `Server did not exit within ${STOP_TIMEOUT_MS} ms of SIGTERM and was killed with SIGKILL\n${stderr.tail(20).join("\n")}`,
        );
      }
      if (exitedOnItsOwn) {
        throw new HarnessError(
          `Server exited on its own with code ${code}\n${stderr.tail(20).join("\n")}`,
        );
      }
      if (code !== 0) {
        throw new HarnessError(
          `Server exited with code ${code}\n${stderr.tail(20).join("\n")}`,
        );
      }
    },
  };
}
