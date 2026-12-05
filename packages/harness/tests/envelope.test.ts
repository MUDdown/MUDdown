import { describe, it, expect } from "vitest";
import { validateEnvelope, EnvelopeError } from "../src/envelope.js";

const ok = { v: 1, id: "1", type: "system", timestamp: "2026-12-05T00:00:00.000Z", muddown: ":::system{type=\"notification\"}\nHi\n:::" };
const enc = (o: unknown) => JSON.stringify(o);

describe("validateEnvelope", () => {
  it("returns a valid envelope", () => expect(validateEnvelope(enc(ok))).toEqual(ok));
  it("accepts an empty muddown with meta", () => {
    expect(validateEnvelope(enc({ ...ok, muddown: "", meta: { ready: true } })).meta).toEqual({ ready: true });
  });
  it("accepts a command ack's meta", () => {
    const meta = { commandId: "c", commandDone: true };
    expect(validateEnvelope(enc({ ...ok, muddown: "", meta })).meta).toEqual(meta);
  });
  it("accepts narrative without a container block", () => {
    expect(() => validateEnvelope(enc({ ...ok, type: "narrative", muddown: "The wind howls." }))).not.toThrow();
  });
  it.each([
    ["not JSON", "{oops"],
    ["wrong version", enc({ ...ok, v: 2 })],
    ["empty id", enc({ ...ok, id: "" })],
    ["unknown type", enc({ ...ok, type: "chat" })],
    ["bad timestamp", enc({ ...ok, timestamp: "yesterday" })],
    ["non-string muddown", enc({ ...ok, muddown: 5 })],
    ["array meta", enc({ ...ok, meta: [] })],
    ["system text with no block", enc({ ...ok, muddown: "plain text" })],
    ["empty meta.commandId", enc({ ...ok, meta: { commandId: "" } })],
    ["non-string meta.commandId", enc({ ...ok, meta: { commandId: 7 } })],
    ["meta.commandDone false", enc({ ...ok, meta: { commandId: "c", commandDone: false } })],
    ["meta.commandDone as a string", enc({ ...ok, meta: { commandId: "c", commandDone: "true" } })],
    ["meta.ready false", enc({ ...ok, meta: { ready: false } })],
    ["meta.ready null", enc({ ...ok, meta: { ready: null } })],
  ])("rejects %s", (_label, raw) => expect(() => validateEnvelope(raw)).toThrow(EnvelopeError));
});
