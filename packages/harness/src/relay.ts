import { connect } from "node:net";
import type { Socket } from "node:net";
import { WebSocketServer } from "ws";
import type { RawData, WebSocket } from "ws";
import { selectSubprotocol } from "./telnet-stub.js";

export interface RelayOptions {
  targetHost: string;
  targetPort: number;
  port?: number;
  /** How long to wait for the target to accept the connection. Default 10,000 ms. */
  connectTimeoutMs?: number;
  /** Where one-line diagnostics go. Default `console.error`. */
  log?: (line: string) => void;
  /** Opens the TCP connection to the target; tests replace it. Default `net.connect`. */
  createSocket?: (host: string, port: number) => Socket;
}

export interface Relay {
  wsUrl: string;
  stop(): Promise<void>;
}

export const RELAY_CONNECT_TIMEOUT_MS = 10_000;
const STOP_GRACE_MS = 1000;
const END_GRACE_MS = 1000;

function rawToBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return data;
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLocalOrigin(origin: string): boolean {
  if (!URL.canParse(origin)) return false;
  const url = new URL(origin);
  return (url.protocol === "http:" || url.protocol === "https:") && LOCAL_HOSTNAMES.has(url.hostname);
}

/**
 * Stand-in for a WebSocket-to-telnet relay such as mudrelay. The destination is fixed at
 * start-up; nothing in a request can change it.
 */
export async function startRelay(options: RelayOptions): Promise<Relay> {
  const {
    targetHost,
    targetPort,
    port = 0,
    connectTimeoutMs = RELAY_CONNECT_TIMEOUT_MS,
    log = console.error,
    createSocket = (host, targetPortNumber) => connect({ host, port: targetPortNumber }),
  } = options;
  const target = `${targetHost}:${targetPort}`;
  const open = new Set<WebSocket>();
  const tcpSockets = new Set<Socket>();
  let stopping: Promise<void> | undefined;

  // Must stay loopback-only so the dev relay never becomes an open relay to the target game.
  // A page on another site open in the developer's browser must not reach the game through it.
  const server = new WebSocketServer({
    host: "localhost",
    port,
    handleProtocols: selectSubprotocol,
    verifyClient: ({ origin }: { origin: string | undefined }, done: (ok: boolean, code?: number) => void) =>
      done(origin === undefined || isLocalOrigin(origin), 403),
  });
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.once("listening", () => {
      server.off("error", fail);
      ready();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("relay did not bind a TCP port");

  server.on("connection", (ws) => {
    open.add(ws);
    const tcp = createSocket(targetHost, targetPort);
    tcpSockets.add(tcp);
    let failure: string | undefined;
    const connectTimer = setTimeout(() => {
      failure = "ETIMEDOUT";
      tcp.destroy();
    }, connectTimeoutMs);
    tcp.once("connect", () => clearTimeout(connectTimer));

    ws.on("message", (data) => {
      tcp.write(rawToBuffer(data));
    });
    ws.on("close", () => {
      open.delete(ws);
      tcp.end();
      const fallback = setTimeout(() => tcp.destroy(), END_GRACE_MS);
      tcp.once("close", () => clearTimeout(fallback));
    });
    ws.on("error", (err) => {
      log(`relay: ${target}: ${err.message}`);
      open.delete(ws);
      tcp.destroy();
      ws.terminate();
    });

    tcp.on("data", (chunk: Buffer) => {
      ws.send(chunk, { binary: true });
    });
    tcp.on("error", (err: NodeJS.ErrnoException) => {
      failure ??= err.code ?? "error";
      log(`relay: ${target}: ${err.message || err.code || "error"}`);
    });
    tcp.on("close", () => {
      clearTimeout(connectTimer);
      tcpSockets.delete(tcp);
      if (failure === undefined) ws.close(1000);
      else ws.close(1011, `connection failed: ${failure}`);
    });
  });

  return {
    wsUrl: `ws://localhost:${address.port}`,
    stop: () => {
      stopping ??= (async () => {
        const closing = [...open];
        for (const ws of closing) ws.close(1001);
        for (const tcp of tcpSockets) tcp.destroy();
        const timers = closing.map((ws) => setTimeout(() => ws.terminate(), STOP_GRACE_MS));
        await new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done())));
        for (const timer of timers) clearTimeout(timer);
      })();
      return stopping;
    },
  };
}
