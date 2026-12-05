import { randomUUID } from "node:crypto";
import type { ServerMessage } from "@muddown/shared";
import WebSocket from "ws";
import { validateEnvelope } from "./envelope.js";
import { HarnessError } from "./launcher.js";

export interface CommandResult {
  /** Everything received from send to ack, ack included. */
  envelopes: ServerMessage[];
  /** Envelopes without the ack. */
  replies: ServerMessage[];
  /** Replies' non-empty muddown joined with a blank line. */
  text: string;
  /** True when the connection closed before an ack. */
  closed: boolean;
}

export interface ConnectOptions {
  ticket?: string;
  /** Milliseconds, for connect, command and waitFor. Default 5000. */
  timeout?: number;
  /** Called for each envelope violation. */
  onProblem?: (problem: string) => void;
  /** Rejects in-flight waits when it resolves (the server process exiting). */
  serverExited?: Promise<number | null>;
  /** Last server stderr lines, appended to the server-death error. */
  serverTail?: () => string[];
}

export interface Session {
  /** Every envelope, in arrival order. */
  readonly messages: readonly ServerMessage[];
  readonly closeCode: number | undefined;
  /**
   * Send a command and resolve with every envelope received from the moment it is sent up to and
   * including its ack (or the close). Those envelopes are claimed: waitFor() will not match them.
   * Envelopes outside that window, such as a broadcast that arrived before the send, stay visible
   * to waitFor(). command() never moves the waitFor() cursor.
   */
  command(text: string, options?: { timeout?: number }): Promise<CommandResult>;
  /**
   * Resolve with the first envelope at or after the waitFor() cursor that matches predicate and is not
   * claimed by a command() result, then move the cursor past it. Envelopes skipped over on the way
   * are not revisited, so an envelope is matched by at most one waitFor() call. The cursor starts just
   * after the meta.ready connect marker.
   */
  waitFor(
    predicate: (m: ServerMessage) => boolean,
    options?: { timeout?: number },
  ): Promise<ServerMessage>;
  close(): Promise<void>;
}

const DEFAULT_TIMEOUT = 5000;
const ABNORMAL_CLOSE = 1006;
const CLOSE_GRACE_MS = 1000;

type Poll<T> = { done: true; value: T } | { done: false };

class WsSession implements Session {
  readonly messages: ServerMessage[] = [];
  closeCode: number | undefined;
  /** Next index waitFor() reads from; only waitFor() advances it. */
  private cursor = 0;
  /** Indexes of envelopes returned by command(), which waitFor() skips. */
  private readonly claimed = new Set<number>();
  private closed = false;
  private socketError: Error | undefined;
  private problem: string | undefined;
  private exitCode: number | null | undefined;
  private exited = false;
  private readonly listeners = new Set<() => void>();
  private readonly hasExitSignal: boolean;

  constructor(
    private readonly ws: WebSocket,
    private readonly defaultTimeout: number,
    onProblem: ((problem: string) => void) | undefined,
    serverExited: Promise<number | null> | undefined,
    private readonly serverTail: (() => string[]) | undefined,
  ) {
    this.hasExitSignal = serverExited !== undefined;
    ws.on("message", (data) => {
      const raw = data.toString();
      try {
        this.messages.push(validateEnvelope(raw));
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        this.problem = text;
        onProblem?.(text);
      }
      this.notify();
    });
    ws.on("close", (code) => {
      this.closed = true;
      this.closeCode = code;
      this.notify();
    });
    ws.on("error", (err) => {
      this.socketError = err;
      this.notify();
    });
    serverExited?.then((code) => {
      this.exited = true;
      this.exitCode = code;
      this.notify();
    });
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** Re-runs `poll` on every state change until it is done, throws, or the timeout fires. */
  private wait<T>(what: string, timeout: number, poll: () => Poll<T>): Promise<T> {
    const startCount = this.messages.length;
    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const finish = (fn: () => void): void => {
        if (timer !== undefined) clearTimeout(timer);
        this.listeners.delete(check);
        fn();
      };
      const check = (): void => {
        try {
          if (this.problem !== undefined) {
            const text = this.problem;
            this.problem = undefined;
            throw new HarnessError(text);
          }
          // Poll first: an envelope that already arrived wins over a server exit that came after it.
          const result = poll();
          if (result.done) {
            finish(() => resolve(result.value));
            return;
          }
          if (this.exited) {
            const code = this.exitCode === null ? "null (killed by a signal)" : String(this.exitCode);
            const tail = this.serverTail?.() ?? [];
            const stderr = tail.length > 0 ? `\nLast server stderr:\n${tail.join("\n")}` : "";
            throw new HarnessError(`Server exited with code ${code} while waiting for ${what}${stderr}`);
          }
        } catch (err) {
          finish(() => reject(err));
        }
      };
      timer = setTimeout(() => {
        finish(() =>
          reject(
            new HarnessError(
              `Timed out after ${timeout} ms waiting for ${what} (${this.messages.length - startCount} envelopes received meanwhile)`,
            ),
          ),
        );
      }, timeout);
      this.listeners.add(check);
      check();
    });
  }

  private connectionLost(): Error {
    return this.socketError ?? new HarnessError(`Connection closed with code ${this.closeCode}`);
  }

  waitFor(
    predicate: (m: ServerMessage) => boolean,
    options: { timeout?: number } = {},
  ): Promise<ServerMessage> {
    return this.waitMatching("waitFor", predicate, options.timeout ?? this.defaultTimeout);
  }

  /** waitFor() with the description used in timeout and server-death errors. */
  waitMatching(what: string, predicate: (m: ServerMessage) => boolean, timeout: number): Promise<ServerMessage> {
    return this.wait<ServerMessage>(what, timeout, () => {
      for (let i = this.cursor; i < this.messages.length; i++) {
        const m = this.messages[i];
        if (m !== undefined && !this.claimed.has(i) && predicate(m)) {
          this.cursor = i + 1;
          return { done: true, value: m };
        }
      }
      const dying = this.closeCode === ABNORMAL_CLOSE && this.hasExitSignal;
      if ((this.closed || this.socketError !== undefined) && !dying) throw this.connectionLost();
      return { done: false };
    });
  }

  command(text: string, options: { timeout?: number } = {}): Promise<CommandResult> {
    const id = randomUUID();
    const from = this.messages.length;
    const promise = this.wait<CommandResult>(`command "${text}"`, options.timeout ?? this.defaultTimeout, () => {
      for (let i = from; i < this.messages.length; i++) {
        const m = this.messages[i];
        if (m?.meta?.commandId === id && m.meta.commandDone === true) {
          this.claim(from, i + 1);
          return { done: true, value: result(id, this.messages.slice(from, i + 1), false) };
        }
      }
      // An abnormal close usually means the server process died; keep waiting for its exit report.
      const dying = this.closeCode === ABNORMAL_CLOSE && this.hasExitSignal;
      if ((this.closed || this.socketError !== undefined) && !dying) {
        this.claim(from, this.messages.length);
        return { done: true, value: result(id, this.messages.slice(from), true) };
      }
      return { done: false };
    });
    this.ws.send(
      JSON.stringify({ v: 1, id, type: "command", timestamp: new Date().toISOString(), command: text }),
      () => undefined,
    );
    return promise;
  }

  private claim(from: number, to: number): void {
    for (let i = from; i < to; i++) this.claimed.add(i);
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.ws.terminate(), CLOSE_GRACE_MS);
      this.ws.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.close();
    });
  }
}

function result(id: string, envelopes: ServerMessage[], closed: boolean): CommandResult {
  const replies = envelopes.filter((m) => !(m.meta?.commandId === id && m.meta.commandDone === true));
  return {
    envelopes,
    replies,
    text: replies
      .map((m) => m.muddown)
      .filter((t) => t !== "")
      .join("\n\n"),
    closed,
  };
}

export function withTicket(wsUrl: string, ticket: string): string {
  const url = new URL(wsUrl);
  url.searchParams.set("ticket", ticket);
  return url.toString();
}

/** Resolves once the envelope with meta.ready === true has arrived. */
export async function connectSession(wsUrl: string, options: ConnectOptions = {}): Promise<Session> {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  const ws = new WebSocket(options.ticket === undefined ? wsUrl : withTicket(wsUrl, options.ticket));
  const session = new WsSession(ws, timeout, options.onProblem, options.serverExited, options.serverTail);
  try {
    await session.waitMatching("the meta.ready connect marker", (m) => m.meta?.ready === true, timeout);
  } catch (err) {
    ws.terminate();
    throw err;
  }
  return session;
}
