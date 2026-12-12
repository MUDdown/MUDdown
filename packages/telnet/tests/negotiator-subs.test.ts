import { describe, it, expect } from "vitest";
import { Negotiator } from "../src/negotiator.js";
import type { NegotiatorEffect } from "../src/negotiator.js";
import { DO, IAC, SB, SE, WILL } from "../src/constants.js";

const bytes = (...parts: (number | string)[]): number[] =>
  parts.flatMap((p) => (typeof p === "number" ? [p] : [...p].map((c) => c.charCodeAt(0))));
const make = (over: Partial<ConstructorParameters<typeof Negotiator>[0]> = {}) =>
  new Negotiator({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: false, cols: 80, rows: 24, ...over });
const sent = (effects: NegotiatorEffect[]): number[] =>
  effects.flatMap((e) => (e.kind === "send" ? [...e.bytes] : []));
const ask = (n: Negotiator, verb: 251 | 252 | 253 | 254, option: number) => n.handle({ kind: "negotiate", verb, option });
const sub = (n: Negotiator, option: number, ...data: number[]) =>
  n.handle({ kind: "subnegotiation", option, data: Uint8Array.from(data) });

const env = (...parts: (number | string)[]) => bytes(IAC, SB, 39, ...parts, IAC, SE);

describe("NEW-ENVIRON", () => {
  const VARS = [0, "CLIENT_NAME", 1, "MUDdown", 0, "CLIENT_VERSION", 1, "0.1.0", 0, "CHARSET", 1, "UTF-8",
    0, "MTTS", 1, "781", 0, "TERMINAL_TYPE", 1, "XTERM-TRUECOLOR"];
  const ALL = env(0, ...VARS);
  it("agrees and answers an empty SEND with every variable", () => {
    const n = make();
    expect(sent(ask(n, DO, 39))).toEqual([IAC, WILL, 39]);
    expect(sent(sub(n, 39, 1))).toEqual(env(0, ...VARS, 3, "MARKDOWN", 1, "0"));
  });
  it("treats a bare VAR as a request for every variable", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, 1, 0))).toEqual(ALL);
  });
  it("treats a bare VAR and USERVAR as a request for everything", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, 1, 0, 3))).toEqual(env(0, ...VARS, 3, "MARKDOWN", 1, "0"));
  });
  it("answers a named SEND with exactly those names, valueless when unknown", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, ...bytes(1, 0, "MTTS", 0, "NOPE", 3, "OSC_HYPERLINKS")))).toEqual(
      env(0, 0, "MTTS", 1, "781", 0, "NOPE", 3, "OSC_HYPERLINKS"),
    );
  });
  it("unescapes ESC in names and re-escapes them in the reply", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, ...bytes(1, 0, "A", 2, 0, "B")))).toEqual(env(0, 0, "A", 2, 0, "B"));
  });
  it("doubles an IAC byte in a requested name when echoing it", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, ...bytes(1, 0, "A", 255)))).toEqual(env(0, 0, "A", 255, 255));
  });
  it("stays silent before NEW-ENVIRON is agreed", () => {
    expect(sub(make(), 39, 1)).toEqual([]);
  });
  it("reports MARKDOWN as a user variable when asked for it by name", () => {
    const on = make({ markdown: true });
    ask(on, DO, 39);
    expect(sent(sub(on, 39, ...bytes(1, 3, "MARKDOWN")))).toEqual(env(0, 3, "MARKDOWN", 1, "1"));
    for (const n of [make({ markdown: false }), make()]) {
      ask(n, DO, 39);
      expect(sent(sub(n, 39, ...bytes(1, 3, "MARKDOWN")))).toEqual(env(0, 3, "MARKDOWN", 1, "0"));
    }
  });
  it("includes MARKDOWN when asked for every variable, and for every user variable", () => {
    const n = make({ markdown: true });
    ask(n, DO, 39);
    const withMarkdown = env(0, ...VARS, 3, "MARKDOWN", 1, "1");
    expect(sent(sub(n, 39, 1))).toEqual(withMarkdown);
    expect(sent(sub(n, 39, 1, 0, 3))).toEqual(withMarkdown);
    expect(sent(sub(n, 39, 1, 3))).toEqual(env(0, 3, "MARKDOWN", 1, "1"));
    expect(sent(sub(n, 39, ...bytes(1, 0, "MTTS", 3)))).toEqual(env(0, 0, "MTTS", 1, "781", 3, "MARKDOWN", 1, "1"));
  });
  it("answers MARKDOWN asked for as a VAR without a value", () => {
    const n = make({ markdown: true });
    ask(n, DO, 39);
    expect(sent(sub(n, 39, ...bytes(1, 0, "MARKDOWN")))).toEqual(env(0, 0, "MARKDOWN"));
  });
});

describe("CHARSET", () => {
  const request = (text: string) => bytes(1, text);
  it("accepts UTF-8 when offered, whatever the order or case", () => {
    const n = make();
    expect(sent(ask(n, WILL, 42))).toEqual([IAC, DO, 42]);
    expect(sub(n, 42, ...request(" ISO-8859-1 utf-8 US-ASCII"))).toEqual([
      { kind: "send", bytes: Uint8Array.from(bytes(IAC, SB, 42, 2, "utf-8", IAC, SE)) },
      { kind: "charset", encoding: "utf-8" },
    ]);
  });
  it("falls back to ISO-8859-1, then US-ASCII, as latin1", () => {
    const a = make(); ask(a, WILL, 42);
    expect(sub(a, 42, ...request(";US-ASCII;ISO-8859-1"))).toEqual([
      { kind: "send", bytes: Uint8Array.from(bytes(IAC, SB, 42, 2, "ISO-8859-1", IAC, SE)) },
      { kind: "charset", encoding: "latin1" },
    ]);
    const b = make(); ask(b, WILL, 42);
    expect(sub(b, 42, ...request(" US-ASCII")).at(-1)).toEqual({ kind: "charset", encoding: "latin1" });
  });
  it("rejects a request with nothing it knows", () => {
    const n = make(); ask(n, WILL, 42);
    expect(sub(n, 42, ...request(" KOI8-R BIG5"))).toEqual([{ kind: "send", bytes: Uint8Array.from([IAC, SB, 42, 3, IAC, SE]) }]);
  });
  it("skips a [TTABLE] prefix", () => {
    const n = make(); ask(n, WILL, 42);
    expect(sub(n, 42, ...bytes(1, "[TTABLE]", 1, " UTF-8")).at(-1)).toEqual({ kind: "charset", encoding: "utf-8" });
  });
  it("reports the settled charset in NEW-ENVIRON", () => {
    const n = make(); ask(n, WILL, 42); ask(n, DO, 39);
    sub(n, 42, ...request(" ISO-8859-1"));
    expect(sent(sub(n, 39, ...bytes(1, 0, "CHARSET")))).toEqual(env(0, 0, "CHARSET", 1, "ISO-8859-1"));
  });
  it("stays silent before CHARSET is agreed", () => {
    expect(sub(make(), 42, ...request(" UTF-8"))).toEqual([]);
  });
});
