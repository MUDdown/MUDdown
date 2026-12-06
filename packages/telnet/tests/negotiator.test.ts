import { describe, it, expect } from "vitest";
import { Negotiator, mttsValue } from "../src/negotiator.js";
import type { NegotiatorEffect } from "../src/negotiator.js";
import { DO, DONT, IAC, SB, SE, WILL, WONT } from "../src/constants.js";

const bytes = (...parts: (number | string)[]): number[] =>
  parts.flatMap((p) => (typeof p === "number" ? [p] : [...p].map((c) => c.charCodeAt(0))));
const make = (over: Partial<ConstructorParameters<typeof Negotiator>[0]> = {}) =>
  new Negotiator({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: false, cols: 80, rows: 24, ...over });
const sent = (effects: NegotiatorEffect[]): number[] =>
  effects.flatMap((e) => (e.kind === "send" ? [...e.bytes] : []));
const ask = (n: Negotiator, verb: 251 | 252 | 253 | 254, option: number) => n.handle({ kind: "negotiate", verb, option });
const sub = (n: Negotiator, option: number, ...data: number[]) =>
  n.handle({ kind: "subnegotiation", option, data: Uint8Array.from(data) });

describe("mttsValue", () => {
  it("is 781 without TLS and 2829 with", () => {
    expect(mttsValue(false)).toBe(781);
    expect(mttsValue(true)).toBe(2829);
  });
});

describe("Negotiator", () => {
  it("agrees to TTYPE and walks the three names, repeating the last", () => {
    const n = make({ secure: true });
    expect(sent(ask(n, DO, 24))).toEqual([IAC, WILL, 24]);
    const reply = (text: string) => bytes(IAC, SB, 24, 0, text, IAC, SE);
    expect(sent(sub(n, 24, 1))).toEqual(reply("MUDdown"));
    expect(sent(sub(n, 24, 1))).toEqual(reply("XTERM-TRUECOLOR"));
    expect(sent(sub(n, 24, 1))).toEqual(reply("MTTS 2829"));
    expect(sent(sub(n, 24, 1))).toEqual(reply("MTTS 2829"));
  });
  it("starts the terminal-type list over after DONT TTYPE and DO TTYPE", () => {
    const n = make();
    const reply = (text: string) => bytes(IAC, SB, 24, 0, text, IAC, SE);
    ask(n, DO, 24);
    expect(sent(sub(n, 24, 1))).toEqual(reply("MUDdown"));
    expect(sent(sub(n, 24, 1))).toEqual(reply("XTERM-TRUECOLOR"));
    expect(sent(ask(n, DONT, 24))).toEqual([IAC, WONT, 24]);
    expect(sent(ask(n, DO, 24))).toEqual([IAC, WILL, 24]);
    expect(sent(sub(n, 24, 1))).toEqual(reply("MUDdown"));
  });
  it("sends the minimum width for a NaN size", () => {
    const n = make({ cols: Number.NaN });
    expect(sent(ask(n, DO, 31))).toEqual([IAC, WILL, 31, IAC, SB, 31, 0, 20, 0, 24, IAC, SE]);
  });
  it("sends the minimum size when resized to NaN", () => {
    const n = make();
    ask(n, DO, 31);
    expect(sent(n.resize(Number.NaN, 5))).toEqual([IAC, SB, 31, 0, 20, 0, 10, IAC, SE]);
  });
  it.each([
    ["accepted TTYPE", 24],
    ["accepted NAWS", 31],
    ["accepted NEW-ENVIRON", 39],
    ["refused LINEMODE", 34],
  ])("does not answer a repeated DO for %s", (_label, option) => {
    const n = make();
    expect(sent(ask(n, DO, option))).not.toEqual([]);
    expect(ask(n, DO, option)).toEqual([]);
  });
  it("agrees to NAWS and sends the size", () => {
    expect(sent(ask(make(), DO, 31))).toEqual([IAC, WILL, 31, IAC, SB, 31, 0, 80, 0, 24, IAC, SE]);
  });
  it("doubles a size byte of 255 and clamps small sizes", () => {
    const n = make();
    ask(n, DO, 31);
    expect(sent(n.resize(255, 5))).toEqual([IAC, SB, 31, 0, 255, 255, 0, 10, IAC, SE]);
  });
  it("sends no size before NAWS is agreed", () => expect(make().resize(100, 40)).toEqual([]));
  it("reports hidden input on WILL ECHO and visible on WONT ECHO, every time", () => {
    const n = make();
    for (let i = 0; i < 2; i++) {
      expect(ask(n, WILL, 1)).toEqual([{ kind: "send", bytes: Uint8Array.from([IAC, DO, 1]) }, { kind: "echo", hidden: true }]);
      expect(ask(n, WONT, 1)).toEqual([{ kind: "send", bytes: Uint8Array.from([IAC, DONT, 1]) }, { kind: "echo", hidden: false }]);
    }
  });
  it.each([
    ["DO ECHO", DO, 1, [IAC, WONT, 1]],
    ["WILL EOR", WILL, 25, [IAC, DO, 25]],
    ["WILL SGA", WILL, 3, [IAC, DONT, 3]],
    ["DO CHARSET", DO, 42, [IAC, WONT, 42]],
    ["WILL GMCP", WILL, 201, [IAC, DONT, 201]],
    ["WILL MXP", WILL, 91, [IAC, DONT, 91]],
    ["WILL MSP", WILL, 90, [IAC, DONT, 90]],
    ["WILL MSSP", WILL, 70, [IAC, DONT, 70]],
    ["DO LINEMODE", DO, 34, [IAC, WONT, 34]],
  ] as const)("answers %s", (_label, verb, option, reply) => expect(sent(ask(make(), verb, option))).toEqual([...reply]));
  it("does not answer the same request twice", () => {
    const n = make();
    ask(n, WILL, 201);
    expect(ask(n, WILL, 201)).toEqual([]);
  });
  it("stays silent on WONT and DONT for options it never enabled", () => {
    const n = make();
    expect(ask(n, WONT, 201)).toEqual([]);
    expect(ask(n, DONT, 24)).toEqual([]);
  });
  it("stays silent on WONT ECHO when ECHO was never enabled", () => {
    expect(ask(make(), WONT, 1)).toEqual([]);
  });
  it("agrees to NEW-ENVIRON and CHARSET offers", () => {
    const n = make();
    expect(sent(ask(n, DO, 39))).toEqual([IAC, WILL, 39]);
    expect(sent(ask(n, WILL, 42))).toEqual([IAC, DO, 42]);
  });
  it("produces no effects for command events", () => {
    expect(make().handle({ kind: "command", command: 241 })).toEqual([]);
  });
  it("stops answering TTYPE and NAWS after DONT", () => {
    const n = make();
    ask(n, DO, 24);
    ask(n, DO, 31);
    expect(sent(ask(n, DONT, 24))).toEqual([IAC, WONT, 24]);
    expect(sent(ask(n, DONT, 31))).toEqual([IAC, WONT, 31]);
    expect(sub(n, 24, 1)).toEqual([]);
    expect(n.resize(100, 40)).toEqual([]);
  });
});
