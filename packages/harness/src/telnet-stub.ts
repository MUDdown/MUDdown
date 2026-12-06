import { WebSocketServer } from "ws";
import type { RawData, WebSocket } from "ws";

export type StubStep =
  | { send: Uint8Array | string }
  | { expect: Uint8Array | string; timeout?: number }
  | { wait: number }
  | { close: number };

export interface TelnetStubOptions {
  script: StubStep[];
  /** `"echo"` picks the first known subprotocol the client offered; `"none"` selects no subprotocol. */
  subprotocol?: "echo" | "none";
}

export interface TelnetStub {
  /** WebSocket URL of the stub. */
  url: string;
  /** Handshakes the server completed, including ones the client then rejected. */
  connections(): number;
  /** Bytes received on the latest connection only. */
  received(): Uint8Array;
  /** Problems from all connections, each prefixed with its connection number. An empty list does not by itself prove the script finished. */
  problems(): string[];
  stop(): Promise<void>;
}

// Mirrors TELNET_SUBPROTOCOLS in packages/client/src/telnet-session.ts; keep the two in step.
const KNOWN_PROTOCOLS = ["telnet.mudstandards.org", "telnet", "binary"];

/** The first of the client's offered protocols that is a known telnet one, else none. */
export function selectSubprotocol(offered: Set<string>): string | false {
  return [...offered].find((name) => KNOWN_PROTOCOLS.includes(name)) ?? false;
}
const DEFAULT_EXPECT_TIMEOUT = 2000;
const STOP_GRACE_MS = 1000;

function toBytes(value: Uint8Array | string): Buffer {
  return typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
}

function rawToBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return data;
}

/** Show bytes as a quoted string with everything outside printable ASCII escaped. */
function show(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) {
    if (b === 0x22 || b === 0x5c) out += "\\" + String.fromCharCode(b);
    else if (b >= 0x20 && b < 0x7f) out += String.fromCharCode(b);
    else out += "\\x" + b.toString(16).padStart(2, "0");
  }
  return `"${out}"`;
}

class Connection {
  private buffer = Buffer.alloc(0);
  private cursor = 0;
  private closed = false;
  private wake: (() => void) | undefined;

  constructor(
    private readonly ws: WebSocket,
    private readonly problems: string[],
    private readonly number: number,
  ) {
    ws.on("message", (data) => {
      this.buffer = Buffer.concat([this.buffer, rawToBuffer(data)]);
      this.wake?.();
    });
    ws.on("close", () => {
      this.closed = true;
      this.wake?.();
    });
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.buffer);
  }

  /** Resolve after `ms`, or sooner when the connection closes or `check` becomes true. */
  private pause(ms: number, check: () => boolean): Promise<void> {
    return new Promise((done) => {
      const finish = () => {
        clearTimeout(timer);
        this.wake = undefined;
        done();
      };
      const timer = setTimeout(finish, ms);
      this.wake = () => {
        if (this.closed || check()) finish();
      };
      this.wake();
    });
  }

  private find(needle: Buffer): number {
    return this.buffer.indexOf(needle, this.cursor);
  }

  async run(script: StubStep[]): Promise<void> {
    for (const [index, step] of script.entries()) {
      if (this.closed) return;
      if ("send" in step) {
        this.ws.send(toBytes(step.send), { binary: true });
      } else if ("wait" in step) {
        await this.pause(step.wait, () => false);
      } else if ("close" in step) {
        this.ws.close(step.close);
        return;
      } else {
        const needle = toBytes(step.expect);
        const timeout = step.timeout ?? DEFAULT_EXPECT_TIMEOUT;
        await this.pause(timeout, () => this.find(needle) !== -1);
        const at = this.find(needle);
        if (at !== -1) {
          this.cursor = at + needle.length;
        } else if (this.closed) {
          return;
        } else {
          this.problems.push(
            `connection ${this.number}, step ${index}: expected ${show(needle)} within ${timeout} ms; received since the previous match: ${show(this.buffer.subarray(this.cursor))}`,
          );
          return;
        }
      }
    }
  }
}

export async function startTelnetStub(options: TelnetStubOptions): Promise<TelnetStub> {
  const { script, subprotocol = "echo" } = options;
  const problems: string[] = [];
  const open = new Set<WebSocket>();
  let accepted = 0;
  let latest: Connection | undefined;
  let stopping: Promise<void> | undefined;

  const server = new WebSocketServer({
    host: "localhost",
    port: 0,
    handleProtocols: subprotocol === "none" ? () => false : selectSubprotocol,
  });
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.once("listening", () => {
      server.off("error", fail);
      ready();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("telnet stub did not bind a TCP port");

  server.on("connection", (ws) => {
    accepted += 1;
    open.add(ws);
    ws.on("close", () => open.delete(ws));
    const number = accepted;
    ws.on("error", (err) => {
      problems.push(`connection ${number}: error: ${err.message}`);
      ws.terminate();
    });
    const connection = new Connection(ws, problems, number);
    latest = connection;
    void connection.run(script).catch((err: unknown) => {
      problems.push(`connection ${number}: script failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });

  return {
    url: `ws://localhost:${address.port}`,
    connections: () => accepted,
    received: () => latest?.bytes() ?? new Uint8Array(),
    problems: () => [...problems],
    stop: () => {
      stopping ??= (async () => {
        const closing = [...open];
        for (const ws of closing) ws.close(1001);
        const timers = closing.map((ws) => setTimeout(() => ws.terminate(), STOP_GRACE_MS));
        await new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done())));
        for (const timer of timers) clearTimeout(timer);
      })();
      return stopping;
    },
  };
}
