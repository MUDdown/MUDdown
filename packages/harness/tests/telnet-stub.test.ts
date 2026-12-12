import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startTelnetStub } from "../src/telnet-stub.js";
import { linksDemoScript } from "../src/telnet-scripts.js";
import type { TelnetStub } from "../src/telnet-stub.js";

const stubs: TelnetStub[] = [];
const sockets: WebSocket[] = [];

async function start(options: Parameters<typeof startTelnetStub>[0]): Promise<TelnetStub> {
  const stub = await startTelnetStub(options);
  stubs.push(stub);
  return stub;
}

function open(url: string, protocols?: string[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols);
    sockets.push(ws);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const text = (b: Uint8Array) => Buffer.from(b).toString("utf8");
const frameText = (data: unknown): string => {
  if (!Buffer.isBuffer(data)) throw new Error("expected a single binary frame");
  return text(data);
};

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const stub of stubs.splice(0)) await stub.stop();
});

describe("startTelnetStub", () => {
  it("runs the script against a client that answers correctly", async () => {
    const stub = await start({ script: [{ send: "hi" }, { expect: "yo" }, { send: "ok" }] });
    const got: string[] = [];
    const binary: boolean[] = [];
    const ws = new WebSocket(stub.url);
    sockets.push(ws);
    const both = new Promise<void>((resolve) => {
      ws.on("message", (data, isBinary) => {
        binary.push(isBinary);
        got.push(frameText(data));
        if (got.length === 1) ws.send(Buffer.from("yo"));
        else resolve();
      });
    });
    await both;
    expect(binary).toEqual([true, true]);
    expect(got).toEqual(["hi", "ok"]);
    expect(stub.problems()).toEqual([]);
    expect(text(stub.received())).toBe("yo");
    expect(stub.connections()).toBe(1);
  });

  it("records an expectation that is not met", async () => {
    const stub = await start({ script: [{ expect: "never", timeout: 100 }] });
    const ws = await open(stub.url);
    ws.send(Buffer.from("other"));
    await pause(300);
    const problems = stub.problems();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("connection 1, step 0:");
    expect(problems[0]).toContain("never");
    expect(problems[0]).toContain("other");
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("selects a known subprotocol by default and none when told", async () => {
    const echo = await start({ script: [] });
    const ws = await open(echo.url, ["x", "telnet"]);
    expect(ws.protocol).toBe("telnet");
    const ordered = await open(echo.url, ["binary", "telnet"]);
    expect(ordered.protocol).toBe("binary");

    const none = await start({ script: [], subprotocol: "none" });
    const err = await new Promise<Error>((resolve) => {
      const c = new WebSocket(none.url, ["telnet"]);
      sockets.push(c);
      c.once("error", resolve);
    });
    expect(err.message).toBe("Server sent no subprotocol");
    const plain = await open(none.url);
    expect(plain.protocol).toBe("");
    expect(none.connections()).toBe(2);
  });

  it("closes with the given code", async () => {
    const stub = await start({ script: [{ close: 4000 }] });
    const code = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(stub.url);
      sockets.push(ws);
      ws.once("close", resolve);
      ws.once("error", reject);
    });
    expect(code).toBe(4000);
  });

  it("stop() closes open connections with 1001 and frees the port", async () => {
    const stub = await start({ script: [{ wait: 10_000 }] });
    const ws = await open(stub.url);
    const closed = new Promise<number>((resolve) => ws.once("close", resolve));
    await stub.stop();
    expect(await closed).toBe(1001);
    await expect(open(stub.url)).rejects.toThrow();
  });
});

describe("linksDemoScript", () => {
  const sent = (steps: ReturnType<typeof linksDemoScript>): string =>
    steps.map((step) => ("send" in step ? Buffer.from(step.send).toString("latin1") : "")).join("");

  it("puts the working links whose text is markup above the hostile links, which hold no working link", () => {
    const text = sent(linksDemoScript());
    const hostile = text.indexOf("Hostile links");
    expect(hostile).toBeGreaterThan(0);
    expect(text.slice(hostile)).not.toContain("send:look");
    expect(text.slice(0, hostile)).toContain("\x1b]8;;send:look\x1b\\<script>alert(1)</script>");
    expect(text.slice(0, hostile)).toContain("[<script>alert(1)</script>](<send:look>)");
  });
});
