import { describe, it, expect } from "vitest";
import { parseGameAddress } from "../src/game-address.js";

describe("parseGameAddress", () => {
  it.each([
    ["wss://example.com/ws", { ok: true, url: "wss://example.com/ws", host: "example.com", secure: true }],
    ["  wss://example.com:8443  ", { ok: true, url: "wss://example.com:8443/", host: "example.com:8443", secure: true }],
    ["example.com/ws", { ok: true, url: "wss://example.com/ws", host: "example.com", secure: true }],
    ["wss://example.com/ws#frag", { ok: true, url: "wss://example.com/ws", host: "example.com", secure: true }],
    ["ws://localhost:4000", { ok: true, url: "ws://localhost:4000/", host: "localhost:4000", secure: false }],
    ["ws://127.0.0.1:4000", { ok: true, url: "ws://127.0.0.1:4000/", host: "127.0.0.1:4000", secure: false }],
    ["ws://[::1]:4000", { ok: true, url: "ws://[::1]:4000/", host: "[::1]:4000", secure: false }],
    ["", { ok: false, reason: "empty" }],
    ["   ", { ok: false, reason: "empty" }],
    ["not a url", { ok: false, reason: "not-a-url" }],
    ["wss://user:pw@example.com", { ok: false, reason: "credentials" }],
    ["wss://user@example.com", { ok: false, reason: "credentials" }],
    ["wss://:pw@example.com", { ok: false, reason: "credentials" }],
    ["user:pw@example.com", { ok: false, reason: "credentials" }],
    ["ws://example.com", { ok: false, reason: "insecure" }],
    ["ws://localhost.example.com", { ok: false, reason: "insecure" }],
    ["https://example.com", { ok: false, reason: "scheme" }],
    ["javascript://example.com/%0aalert(1)", { ok: false, reason: "scheme" }],
  ])("%s", (input, expected) => expect(parseGameAddress(input)).toEqual(expected));
});
