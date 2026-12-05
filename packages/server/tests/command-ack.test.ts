import { describe, it, expect } from "vitest";
import { ackableCommandId, buildCommandAck } from "../src/helpers.js";

describe("ackableCommandId", () => {
  const base = { v: 1, type: "command", timestamp: "2026-12-05T00:00:00Z", command: "look" };
  it("returns the id of a command", () => expect(ackableCommandId({ ...base, id: "abc" })).toBe("abc"));
  it("accepts a 128-character id", () => expect(ackableCommandId({ ...base, id: "x".repeat(128) })).toBe("x".repeat(128)));
  it.each([
    ["missing id", { ...base }],
    ["empty id", { ...base, id: "" }],
    ["numeric id", { ...base, id: 7 }],
    ["129-character id", { ...base, id: "x".repeat(129) }],
    ["ping", { ...base, type: "ping", id: "abc" }],
    ["input", { ...base, type: "input", id: "abc" }],
    ["null", null],
    ["a string", "look"],
  ])("returns undefined for %s", (_label, msg) => expect(ackableCommandId(msg)).toBeUndefined());
});

describe("buildCommandAck", () => {
  it("builds an empty system envelope tagged with the command id", () => {
    const ack = buildCommandAck("abc");
    expect(ack).toMatchObject({ v: 1, type: "system", muddown: "", meta: { commandId: "abc", commandDone: true } });
    expect(ack.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isNaN(Date.parse(ack.timestamp))).toBe(false);
  });
});
