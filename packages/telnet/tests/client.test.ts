import { describe, it, expect } from "vitest";
import { TelnetClient } from "../src/client.js";
import type { ClientEvent } from "../src/client.js";
import { DO, DONT, EOR, GA, IAC, SB, SE, WILL, WONT } from "../src/constants.js";

const bytes = (...parts: (number | string)[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "number" ? [p] : [...p].map((c) => c.charCodeAt(0)))));
const make = () => new TelnetClient({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: true, cols: 80, rows: 24 });
const sent = (events: ClientEvent[]) => events.flatMap((e) => (e.kind === "send" ? [...e.bytes] : []));
const shown = (events: ClientEvent[]) => events.filter((e) => e.kind === "line" || e.kind === "prompt");

describe("TelnetClient", () => {
  it("answers a connect burst of eight options in order", () => {
    const burst = bytes(IAC, WILL, 42, IAC, DO, 24, IAC, DO, 39, IAC, DO, 31, IAC, WILL, 201, IAC, WILL, 91, IAC, WILL, 90, IAC, WILL, 70);
    expect(sent(make().receive(burst))).toEqual([...bytes(
      IAC, DO, 42, IAC, WILL, 24, IAC, WILL, 39, IAC, WILL, 31, IAC, SB, 31, 0, 80, 0, 24, IAC, SE,
      IAC, DONT, 201, IAC, DONT, 91, IAC, DONT, 90, IAC, DONT, 70)]);
  });
  it("shows coloured lines with either line ending", () => {
    expect(shown(make().receive(bytes("plain\r\n\x1b[32mgreen\x1b[0m\n")))).toEqual([
      { kind: "line", runs: [{ text: "plain" }], replaces: false },
      { kind: "line", runs: [{ text: "green", style: { fg: { kind: "palette", index: 2 } } }], replaces: false },
    ]);
  });
  it("shows a line of exactly the length limit as one line, with no blank row after it", () => {
    expect(shown(make().receive(bytes("x".repeat(8192) + "\r\n")))).toEqual([
      { kind: "line", runs: [{ text: "x".repeat(8192) }], replaces: false },
    ]);
  });
  it("breaks a line one character over the limit into the full line and the rest", () => {
    expect(shown(make().receive(bytes("x".repeat(8193) + "\r\n")))).toEqual([
      { kind: "line", runs: [{ text: "x".repeat(8192) }], replaces: false },
      { kind: "line", runs: [{ text: "x" }], replaces: false },
    ]);
  });
  it("keeps a real blank line after a full-length line", () => {
    expect(shown(make().receive(bytes("x".repeat(8192) + "\r\n\r\n")))).toEqual([
      { kind: "line", runs: [{ text: "x".repeat(8192) }], replaces: false },
      { kind: "line", runs: [], replaces: false },
    ]);
  });
  it("shows a prompt on GA at once and on quiet otherwise", () => {
    const c = make();
    expect(shown(c.receive(bytes("> ", IAC, GA)))).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
    c.sendLine("look");
    expect(shown(c.receive(bytes("Choice [1]: ")))).toEqual([]);
    expect(shown(c.quiet())).toEqual([{ kind: "prompt", runs: [{ text: "Choice [1]: " }], replaces: false }]);
  });
  it("shows a prompt on EOR", () => {
    expect(shown(make().receive(bytes("> ", IAC, EOR)))).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
  });
  it("shows text still waiting before the line the player sends", () => {
    const c = make();
    c.receive(bytes("Name: "));
    expect(c.sendLine("hero")).toEqual([
      { kind: "prompt", runs: [{ text: "Name: " }], replaces: false },
      { kind: "send", bytes: bytes("hero\r\n") },
    ]);
  });
  it("reports hidden input around a password", () => {
    const c = make();
    expect(c.receive(bytes(IAC, WILL, 1)).filter((e) => e.kind === "echo")).toEqual([{ kind: "echo", hidden: true }]);
    expect(c.receive(bytes(IAC, WONT, 1)).filter((e) => e.kind === "echo")).toEqual([{ kind: "echo", hidden: false }]);
  });
  it("reads UTF-8 and falls back to Latin-1 for invalid bytes, before and after the charset is settled", () => {
    const c = make();
    expect(shown(c.receive(bytes("caf", 0xe9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "café" }], replaces: false }]);
    c.receive(bytes(IAC, WILL, 42, IAC, SB, 42, 1, " UTF-8 ISO-8859-1", IAC, SE));
    expect(shown(c.receive(bytes("caf", 0xc3, 0xa9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "café" }], replaces: false }]);
  });
  it("reads bytes as Latin-1 once CHARSET accepts ISO-8859-1", () => {
    const c = make();
    c.receive(bytes(IAC, WILL, 42, IAC, SB, 42, 1, " ISO-8859-1", IAC, SE));
    expect(shown(c.receive(bytes(0xc3, 0xa9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "Ã©" }], replaces: false }]);
  });
  it("applies the encoding option to reading", () => {
    const c = new TelnetClient({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: true, cols: 80, rows: 24, encoding: "latin1" });
    expect(shown(c.receive(bytes(0xc3, 0xa9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "Ã©" }], replaces: false }]);
  });
  it("releases a held Latin-1 byte before the prompt mark", () => {
    const c = make();
    expect(shown(c.receive(bytes("Entr", 0xe9, IAC, GA)))).toEqual([{ kind: "prompt", runs: [{ text: "Entré" }], replaces: false }]);
    c.sendLine("x");
    expect(shown(c.receive(bytes("\r\nok\r\n")))).toEqual([
      { kind: "line", runs: [], replaces: false },
      { kind: "line", runs: [{ text: "ok" }], replaces: false },
    ]);
  });
  it("sends in the negotiated charset", () => {
    const c = make();
    c.receive(bytes(IAC, WILL, 42, IAC, SB, 42, 1, " ISO-8859-1", IAC, SE));
    expect(sent(c.sendLine("é"))).toEqual([0xe9, 13, 10]);
  });
  it("passes OSC through and keeps the wrapped text", () => {
    const events = make().receive(bytes("\x1b]8;;https://example.com\x1b\\go\x1b]8;;\x1b\\\n"));
    expect(events.filter((e) => e.kind === "osc")).toHaveLength(2);
    expect(shown(events)).toEqual([{ kind: "line", runs: [{ text: "go", style: { link: "https://example.com" } }], replaces: false }]);
  });
  it("gives the same lines when a frame boundary falls anywhere", () => {
    const stream = bytes(IAC, WILL, 1, "a\x1b[1;31mb", 0xc3, 0xa9, "\x1b[0m\r\n", IAC, WONT, 1, "> ", IAC, GA);
    const whole = shown(make().receive(stream));
    for (let i = 1; i < stream.length; i++) {
      const c = make();
      expect(shown([...c.receive(stream.subarray(0, i)), ...c.receive(stream.subarray(i))]), `cut at ${i}`).toEqual(whole);
    }
  });
});
