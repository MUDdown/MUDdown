import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessError, launchServer } from "./launcher.js";
import type { ServerProcess, StartServerOptions } from "./launcher.js";
import { seedCharacter as seedCharacterRow } from "./seed.js";
import type { SeedCharacterInput, SeededCharacter } from "./seed.js";
import { connectSession } from "./session.js";
import type { Session } from "./session.js";

export type { SeedCharacterInput, SeededCharacter } from "./seed.js";

export interface TestServer {
  /** Changes after restart(). */
  readonly httpUrl: string;
  readonly wsUrl: string;
  readonly dbPath: string;
  readonly pid: number;
  /** Current process's exit; after restart() the new process's. */
  readonly exited: Promise<number | null>;
  /** Last lines of the current process's stderr. */
  stderrTail(lines?: number): string[];
  connect(options?: { as?: SeededCharacter; timeout?: number }): Promise<Session>;
  seedCharacter(input: SeedCharacterInput): SeededCharacter;
  /**
   * Declare pattern as expected until the next takeProblems(). Resolves on the first matching line that
   * arrives after this call; rejects with HarnessError if the process exits first. Await it before the
   * test ends: stderr and WebSocket frames are not ordered. Ignoring it never causes an unhandled rejection.
   */
  expectError(pattern: RegExp): Promise<void>;
  /** Undeclared stderr lines and envelope violations so far; drains them and clears expectations. */
  takeProblems(): string[];
  /** Close every session opened through connect(). */
  closeSessions(): Promise<void>;
  /** Stop the process and start a new one on the same database. Sessions are closed first. */
  restart(): Promise<void>;
  /** Close sessions, stop, remove the temp dir. Rejects with HarnessError listing any remaining problems. */
  stop(): Promise<void>;
}

class Harness implements TestServer {
  private sessions: Session[] = [];
  private problems: string[] = [];
  private patterns: RegExp[] = [];

  constructor(
    private readonly dir: string,
    private readonly options: StartServerOptions,
    private proc: ServerProcess,
  ) {
    this.applyPatterns();
  }

  get httpUrl(): string {
    return this.proc.httpUrl;
  }
  get wsUrl(): string {
    return this.proc.wsUrl;
  }
  get dbPath(): string {
    return this.proc.dbPath;
  }
  get pid(): number {
    return this.proc.pid;
  }
  get exited(): Promise<number | null> {
    return this.proc.exited;
  }
  stderrTail(lines = 10): string[] {
    return this.proc.stderr.tail(lines);
  }

  private applyPatterns(): void {
    for (const p of this.patterns) this.proc.stderr.expect(p);
  }

  async connect(options: { as?: SeededCharacter; timeout?: number } = {}): Promise<Session> {
    const ticket = options.as ? await this.fetchTicket(options.as) : undefined;
    const proc = this.proc;
    const session = await connectSession(proc.wsUrl, {
      ticket,
      timeout: options.timeout,
      onProblem: (problem) => this.problems.push(problem),
      serverExited: proc.exited,
      serverTail: () => proc.stderr.tail(10),
    });
    this.sessions.push(session);
    return session;
  }

  private async fetchTicket(as: SeededCharacter): Promise<string> {
    const res = await fetch(`${this.proc.httpUrl}/auth/ws-ticket`, {
      headers: { Authorization: `Bearer ${as.sessionToken}` },
    });
    if (res.status === 429) {
      throw new HarnessError(
        `Ticket request for ${as.name} was rate limited (429): the server allows 5 tickets per account per minute`,
      );
    }
    if (res.status !== 200) {
      throw new HarnessError(`Ticket request for ${as.name} failed with HTTP ${res.status}`);
    }
    const body: unknown = await res.json();
    if (
      typeof body !== "object" ||
      body === null ||
      !("ticket" in body) ||
      typeof body.ticket !== "string"
    ) {
      throw new HarnessError(`Ticket response for ${as.name} had no ticket`);
    }
    return body.ticket;
  }

  seedCharacter(input: SeedCharacterInput): SeededCharacter {
    if (!this.options.auth) {
      throw new HarnessError("seedCharacter requires a server started with auth: true");
    }
    return seedCharacterRow(this.proc.dbPath, input);
  }

  expectError(pattern: RegExp): Promise<void> {
    this.patterns.push(pattern);
    const proc = this.proc;
    proc.stderr.expect(pattern);
    const arrived = new Promise<void>((resolve, reject) => {
      const off = proc.stderr.onLine((line) => {
        if (!pattern.test(line)) return;
        off();
        resolve();
      });
      // exited resolves after every stderr line has been pushed, so a match always settles first.
      void proc.exited.then((code) => {
        off();
        reject(
          new HarnessError(
            `Server exited with code ${code} before stderr matched ${pattern}\n${proc.stderr.tail(20).join("\n")}`,
          ),
        );
      });
    });
    // Mark handled so a caller that ignores the promise never sees an unhandled rejection.
    arrived.catch(() => {});
    return arrived;
  }

  takeProblems(): string[] {
    const out = [...this.problems, ...this.proc.stderr.takeUnexpected()];
    this.problems = [];
    this.patterns = [];
    this.proc.stderr.clearExpectations();
    return out;
  }

  async closeSessions(): Promise<void> {
    const open = this.sessions;
    this.sessions = [];
    await Promise.all(open.map((s) => s.close()));
  }

  async restart(): Promise<void> {
    await this.closeSessions();
    await this.proc.stop();
    // Keep what the old process wrote; the new process gets a fresh watch.
    this.problems.push(...this.proc.stderr.takeUnexpected());
    this.proc = await launchServer(this.dir, this.options);
    this.applyPatterns();
  }

  async stop(): Promise<void> {
    let stopError: unknown;
    try {
      await this.closeSessions();
      await this.proc.stop();
    } catch (err) {
      stopError = err;
    } finally {
      await rm(this.dir, { recursive: true, force: true });
    }
    const problems = this.takeProblems();
    if (stopError !== undefined) throw stopError;
    if (problems.length > 0) {
      throw new HarnessError(`Server had unreported problems:\n${problems.join("\n")}`);
    }
  }
}

export async function startServer(options: StartServerOptions = {}): Promise<TestServer> {
  const dir = await mkdtemp(join(tmpdir(), "muddown-harness-"));
  try {
    const proc = await launchServer(dir, options);
    return new Harness(dir, options, proc);
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}
