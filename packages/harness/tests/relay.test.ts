import { lookup } from "node:dns";
import { connect as tcpConnect, createServer, Socket as NetSocket } from "node:net";
import type { Server, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RELAY_CONNECT_TIMEOUT_MS, startRelay } from "../src/relay.js";
import type { Relay, RelayOptions } from "../src/relay.js";

const relays: Relay[] = [];
const sockets: WebSocket[] = [];
const servers: Server[] = [];
const tcpSockets: Socket[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const s of tcpSockets.splice(0)) s.destroy();
  for (const relay of relays.splice(0)) await relay.stop();
  for (const server of servers.splice(0)) await new Promise<void>((r) => server.close(() => r()));
});

async function echoServer(): Promise<number> {
  const server = createServer((socket) => {
    tcpSockets.push(socket);
    socket.on("data", (d) => socket.write(d));
    socket.on("error", () => {});
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "localhost", r));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "localhost", r));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  await new Promise<void>((r) => server.close(() => r()));
  return address.port;
}

async function relayTo(targetPort: number, extra: Partial<RelayOptions> = {}): Promise<Relay> {
  const relay = await startRelay({ targetHost: "localhost", targetPort, log: () => {}, ...extra });
  relays.push(relay);
  return relay;
}

function connect(url: string, protocols?: string[], origin?: string): WebSocket {
  const ws = new WebSocket(url, protocols, origin === undefined ? {} : { origin });
  sockets.push(ws);
  return ws;
}

const opened = (ws: WebSocket) =>
  new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

const closed = (ws: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) =>
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );

const nextMessage = (ws: WebSocket) =>
  new Promise<{ data: Buffer; isBinary: boolean }>((resolve) =>
    ws.once("message", (data, isBinary) => {
      if (!Buffer.isBuffer(data)) throw new Error("expected a single binary frame");
      resolve({ data, isBinary });
    }),
  );

describe("startRelay", () => {
  it("copies bytes both ways unchanged, as binary frames", async () => {
    const relay = await relayTo(await echoServer());
    const ws = connect(relay.wsUrl);
    const reply = nextMessage(ws);
    await opened(ws);
    ws.send(Buffer.from([0, 255, 13, 10, 200]));
    const { data, isBinary } = await reply;
    expect(isBinary).toBe(true);
    expect([...data]).toEqual([0, 255, 13, 10, 200]);
  });

  it("ignores host and port in the request URL", async () => {
    const relay = await relayTo(await echoServer());
    const ws = connect(`${relay.wsUrl}/?host=example.com&port=23`);
    const reply = nextMessage(ws);
    await opened(ws);
    ws.send(Buffer.from("hi"));
    expect((await reply).data.toString()).toBe("hi");
  });

  it("writes a text frame as UTF-8 bytes", async () => {
    const relay = await relayTo(await echoServer());
    const ws = connect(relay.wsUrl);
    const reply = nextMessage(ws);
    await opened(ws);
    ws.send("héllo");
    expect((await reply).data.toString("utf8")).toBe("héllo");
  });

  it("picks the first offered subprotocol that is known", async () => {
    const relay = await relayTo(await echoServer());
    const ws = connect(relay.wsUrl, ["other", "binary", "telnet"]);
    await opened(ws);
    expect(ws.protocol).toBe("binary");
  });

  it("selects no subprotocol when the client offers none", async () => {
    const relay = await relayTo(await echoServer());
    const ws = connect(relay.wsUrl);
    await opened(ws);
    expect(ws.protocol).toBe("");
  });

  it("closes the WebSocket with 1000 when the TCP side closes", async () => {
    const relay = await relayTo(await echoServer());
    const ws = connect(relay.wsUrl);
    const done = closed(ws);
    const reply = nextMessage(ws);
    await opened(ws);
    ws.send(Buffer.from("x"));
    await reply;
    for (const s of tcpSockets) s.end();
    expect((await done).code).toBe(1000);
  });

  it("closes the WebSocket with 1011 when nothing listens on the target", async () => {
    const relay = await relayTo(await freePort());
    const ws = connect(relay.wsUrl);
    const { code, reason } = await closed(ws);
    expect(code).toBe(1011);
    expect(reason).toContain("ECONNREFUSED");
  });

  it("logs a failed target with its host and port", async () => {
    const port = await freePort();
    const lines: string[] = [];
    const relay = await relayTo(port, { log: (line) => lines.push(line) });
    const ws = connect(relay.wsUrl);
    await closed(ws);
    expect(lines.some((line) => line.includes(`localhost:${port}`) && line.includes("ECONNREFUSED"))).toBe(true);
  });

  it("delivers the client's last input when it closes at once", async () => {
    const received: Buffer[] = [];
    const server = createServer((socket) => {
      tcpSockets.push(socket);
      socket.on("data", (d) => received.push(d));
      socket.on("error", () => {});
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "localhost", r));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const port = address.port;
    // The TCP connect is still pending when the client's input and close arrive.
    const slowConnect = () =>
      tcpConnect({
        host: "localhost",
        port,
        lookup: (host, options, done) => setTimeout(() => lookup(host, options, done), 100),
      });
    const relay = await relayTo(port, { createSocket: slowConnect });
    const ws = connect(relay.wsUrl);
    await opened(ws);
    ws.send(Buffer.from("quit\r\n"));
    ws.close(1000);
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (Buffer.concat(received).toString() === "quit\r\n") {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 3000) {
          clearInterval(timer);
          reject(new Error(`target received ${JSON.stringify(Buffer.concat(received).toString())}`));
        }
      }, 10);
    });
  });

  it("times out a target that never answers, closing with 1011 ETIMEDOUT", async () => {
    expect(RELAY_CONNECT_TIMEOUT_MS).toBe(10_000);
    const relay = await relayTo(1, { connectTimeoutMs: 50, createSocket: () => new NetSocket() });
    const ws = connect(relay.wsUrl);
    const { code, reason } = await closed(ws);
    expect(code).toBe(1011);
    expect(reason).toContain("ETIMEDOUT");
  });

  it("destroys the TCP connection when the WebSocket closes", async () => {
    const relay = await relayTo(await echoServer());
    const ws = connect(relay.wsUrl);
    const reply = nextMessage(ws);
    await opened(ws);
    ws.send(Buffer.from("x"));
    await reply;
    const [tcp] = tcpSockets;
    const gone = new Promise<void>((r) => tcp?.once("close", () => r()));
    ws.close(1000);
    await gone;
  });

  it("refuses a page from another site without connecting to the target", async () => {
    let connects = 0;
    const relay = await relayTo(await echoServer(), {
      createSocket: (host, port) => {
        connects++;
        return tcpConnect({ host, port });
      },
    });
    const ws = connect(relay.wsUrl, undefined, "https://evil.example");
    const failure = await new Promise<string>((resolve) => {
      ws.once("error", (err) => resolve(err.message));
      ws.once("open", () => resolve("opened"));
    });
    expect(failure).toBe("Unexpected server response: 403");
    expect(connects).toBe(0);
  });

  it.each([["http://localhost:4321"], ["https://127.0.0.1"], ["http://[::1]:8080"], [undefined]])(
    "accepts a page from %s",
    async (origin) => {
      const relay = await relayTo(await echoServer());
      const ws = connect(relay.wsUrl, undefined, origin);
      const reply = nextMessage(ws);
      await opened(ws);
      ws.send(Buffer.from("hi"));
      expect((await reply).data.toString()).toBe("hi");
    },
  );

  it("stop closes clients with 1001 and frees the port", async () => {
    const relay = await relayTo(await echoServer());
    const ws = connect(relay.wsUrl);
    const done = closed(ws);
    await opened(ws);
    await relay.stop();
    expect((await done).code).toBe(1001);
    const rebind = createServer();
    servers.push(rebind);
    await new Promise<void>((r) => rebind.listen(Number(new URL(relay.wsUrl).port), "localhost", r));
  });
});
