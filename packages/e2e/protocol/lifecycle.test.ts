import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { frame, isAck, isReady, openRaw, useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

it("quit says farewell and closes with 4001 without an ack", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("quit");
  expect(r.closed).toBe(true);
  expect(s.closeCode).toBe(4001);
  expect(r.envelopes.map((m) => m.muddown)).toEqual([
    ':::system{type="notification"}\nFarewell, adventurer.\n:::',
  ]);
  expect(s.messages.some(isAck)).toBe(false);
});

const BAD_IDS: Array<[string, Record<string, unknown>]> = [
  ["a missing id", {}],
  ["an empty id", { id: "" }],
  ["a numeric id", { id: 7 }],
  ["a 129-character id", { id: "x".repeat(129) }],
];

it.each(BAD_IDS)("a command with no usable id is handled but not acknowledged (%s)", async (_label, idField) => {
  const raw = openRaw(ctx.server.wsUrl);
  try {
    await raw.next(isReady);
    raw.ws.send(frame({ ...idField, command: "look" }));
    // The room reply proves the command ran; the probe's ack then bounds what could have come before it.
    await raw.next((m) => m.type === "room" && raw.frames.indexOf(m) > raw.frames.findIndex(isReady));
    raw.ws.send(frame({ id: "probe", command: "who" }));
    await raw.next((m) => m.meta?.commandId === "probe" && m.meta.commandDone === true);

    const afterReady = raw.frames.slice(raw.frames.findIndex(isReady) + 1);
    expect(afterReady.filter((m) => m.type === "room")).toHaveLength(1);
    expect(afterReady.filter(isAck)).toHaveLength(1);
  } finally {
    raw.ws.close();
  }
});

it("invalid JSON gets a notification and no ack", async () => {
  ctx.server.expectError(/Invalid JSON/);
  // The server logs the parse error object, so the warning continues with stack-frame lines.
  // Only the frames of that trace are declared: JSON.parse, the server's handler, ws and node internals.
  ctx.server.expectError(/^ {4}at JSON\.parse \(<anonymous>\)$/);
  ctx.server.expectError(/^ {4}at WebSocket\.<anonymous> \(file:\/\/\S*\/packages\/server\/dist\/index\.js:\d+:\d+\)$/);
  ctx.server.expectError(/^ {4}at WebSocket\.emit \(node:events:\d+:\d+\)$/);
  ctx.server.expectError(/^ {4}at Receiver\.emit \(node:events:\d+:\d+\)$/);
  ctx.server.expectError(
    /^ {4}at Receiver\.(?:receiverOnMessage|dataMessage|getData|startLoop|_write) \(\S*\/node_modules\/ws\/lib\/(?:websocket|receiver)\.js:\d+:\d+\)$/,
  );
  // writeOrBuffer is the trace's last frame only because V8 caps stack traces at 10 frames, not because
  // of the call path. These frame patterns go away with #153.
  // Its arrival means the whole trace has arrived.
  const traceDone = ctx.server.expectError(/^ {4}at writeOrBuffer \(node:internal\/streams\/writable:\d+:\d+\)$/);
  const raw = openRaw(ctx.server.wsUrl);
  try {
    await raw.next(isReady);
    raw.ws.send("this is not json");
    const notice = await raw.next((m) => m.muddown.includes("Could not understand that command."));
    expect(notice.muddown).toBe(
      ':::system{type="notification"}\nCould not understand that command.\n:::',
    );

    const probeId = randomUUID();
    raw.ws.send(frame({ id: probeId, command: "who" }));
    await raw.next((m) => m.meta?.commandId === probeId && m.meta.commandDone === true);
    expect(raw.frames.filter(isAck)).toHaveLength(1);
    await traceDone;
  } finally {
    raw.ws.close();
  }
});
