import { describe, it, expect } from "vitest";
import { TelnetParser } from "../src/parser.js";
import type { TelnetEvent } from "../src/parser.js";
import { DO, DONT, EOR, GA, IAC, MAX_SUBNEGOTIATION, SB, SE, TELNET_CLIENT_VERSION, WILL, WONT } from "../src/constants.js";
import { readFileSync } from "node:fs";

const bytes = (...parts: (number | string)[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "number" ? [p] : [...p].map((c) => c.charCodeAt(0)))));

/** Join adjacent data events so a comparison does not depend on where chunks were cut. */
function merge(events: TelnetEvent[]): TelnetEvent[] {
  const out: TelnetEvent[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (e.kind === "data" && last?.kind === "data") {
      out[out.length - 1] = { kind: "data", bytes: Uint8Array.from([...last.bytes, ...e.bytes]) };
    } else out.push(e);
  }
  return out;
}
const parse = (...chunks: Uint8Array[]): TelnetEvent[] => {
  const p = new TelnetParser();
  return merge(chunks.flatMap((c) => p.push(c)));
};

const SAMPLE = bytes("ab", IAC, WILL, 201, "c", IAC, SB, 24, 1, IAC, SE, IAC, IAC, IAC, GA, "d", IAC, SB, 39, 0, IAC, IAC, 1, IAC, SE, IAC, EOR);
const EXPECTED: TelnetEvent[] = [
  { kind: "data", bytes: bytes("ab") },
  { kind: "negotiate", verb: WILL, option: 201 },
  { kind: "data", bytes: bytes("c") },
  { kind: "subnegotiation", option: 24, data: bytes(1) },
  { kind: "data", bytes: bytes(255) },
  { kind: "command", command: GA },
  { kind: "data", bytes: bytes("d") },
  { kind: "subnegotiation", option: 39, data: bytes(0, 255, 1) },
  { kind: "command", command: EOR },
];

describe("TelnetParser", () => {
  it.each([WILL, WONT, DO, DONT] as const)("parses IAC %i <option> as a negotiate event followed by data", (verb) => {
    expect(parse(bytes(IAC, verb, 24, "x"))).toEqual([
      { kind: "negotiate", verb, option: 24 },
      { kind: "data", bytes: bytes("x") },
    ]);
  });
  it("parses data, commands, option requests and subnegotiations", () => expect(parse(SAMPLE)).toEqual(EXPECTED));
  it("gives the same events wherever the stream is cut", () => {
    for (let i = 1; i < SAMPLE.length; i++) {
      expect(parse(SAMPLE.subarray(0, i), SAMPLE.subarray(i)), `cut at ${i}`).toEqual(EXPECTED);
    }
  });
  it("gives the same events one byte at a time", () => {
    expect(parse(...[...SAMPLE].map((b) => bytes(b)))).toEqual(EXPECTED);
  });
  it("abandons a subnegotiation interrupted by another command", () => {
    expect(parse(bytes(IAC, SB, 24, 1, IAC, DO, 31, "x"))).toEqual([
      { kind: "negotiate", verb: DO, option: 31 },
      { kind: "data", bytes: bytes("x") },
    ]);
  });
  it("drops an oversized subnegotiation and carries on", () => {
    const big = new Uint8Array(MAX_SUBNEGOTIATION + 1).fill(65);
    expect(parse(bytes(IAC, SB, 39), big, bytes(IAC, SE, "ok"))).toEqual([{ kind: "data", bytes: bytes("ok") }]);
  });
  it("keeps the version constant in step with package.json", () => {
    const pkg: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(pkg).toMatchObject({ version: TELNET_CLIENT_VERSION });
  });
});
