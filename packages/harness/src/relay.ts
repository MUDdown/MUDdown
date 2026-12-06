import { connect } from "node:net";
import type { Socket } from "node:net";
import { WebSocketServer } from "ws";
import type { RawData, WebSocket } from "ws";
import { selectSubprotocol } from "./telnet-stub.js";

export interface RelayOptions {
  targetHost: string;
  targetPort: number;
  port?: number;
}

export interface Relay {
  wsUrl: string;
  stop(): Promise<void>;
}

const STOP_GRACE_MS = 1000;

function rawToBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return data;
}

/**
 * Stand-in for a WebSocket-to-telnet relay such as mudrelay. The destination is fixed at
 * start-up; nothing in a request can change it.
 */
export async function startRelay(options: RelayOptions): Promise<Relay> {
  const { targetHost, targetPort, port = 0 } = options;
  const open = new Set<WebSocket>();
  const tcpSockets = new Set<Socket>();
  let stopping: Promise<void> | undefined;

  const server = new WebSocketServer({ host: "localhost", port, handleProtocols: selectSubprotocol });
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
    const tcp = connect({ host: targetHost, port: targetPort });
    tcpSockets.add(tcp);
    let failure: string | undefined;

    ws.on("message", (data) => {
      tcp.write(rawToBuffer(data));
    });
    ws.on("close", () => {
      open.delete(ws);
      tcp.destroy();
    });
    ws.on("error", () => {
      open.delete(ws);
      tcp.destroy();
      ws.terminate();
    });

    tcp.on("data", (chunk: Buffer) => {
      ws.send(chunk, { binary: true });
    });
    tcp.on("error", (err: NodeJS.ErrnoException) => {
      failure = err.code ?? "error";
    });
    tcp.on("close", () => {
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
