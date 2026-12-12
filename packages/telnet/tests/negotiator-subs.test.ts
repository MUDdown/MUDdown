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
const LINKS_OFF = [
  "OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND", "OSC_HYPERLINKS_PROMPT", "OSC_HYPERLINKS_GMCP", "OSC_HYPERLINKS_LOCAL",
  "OSC_HYPERLINKS_STYLE_BASIC", "OSC_HYPERLINKS_STYLE_STATES", "OSC_HYPERLINKS_TOOLTIP", "OSC_HYPERLINKS_MENU",
  "OSC_HYPERLINKS_VISIBILITY", "OSC_HYPERLINKS_SPOILER", "OSC_HYPERLINKS_DISABLED", "OSC_HYPERLINKS_SELECTION",
  "OSC_HYPERLINKS_COMPACT", "OSC_HYPERLINKS_PRESETS",
].flatMap((name) => [3, name, 1, "0"]);

describe("NEW-ENVIRON", () => {
  const VARS = [0, "CLIENT_NAME", 1, "MUDdown", 0, "CLIENT_VERSION", 1, "0.1.0", 0, "CHARSET", 1, "UTF-8",
    0, "MTTS", 1, "781", 0, "TERMINAL_TYPE", 1, "XTERM-TRUECOLOR"];
  const ALL = env(0, ...VARS);
  it("agrees and answers an empty SEND with every variable", () => {
    const n = make();
    expect(sent(ask(n, DO, 39))).toEqual([IAC, WILL, 39]);
    expect(sent(sub(n, 39, 1))).toEqual(env(0, ...VARS, 3, "MARKDOWN", 1, "0", ...LINKS_OFF));
  });
  it("treats a bare VAR as a request for every variable", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, 1, 0))).toEqual(ALL);
  });
  it("treats a bare VAR and USERVAR as a request for everything", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, 1, 0, 3))).toEqual(env(0, ...VARS, 3, "MARKDOWN", 1, "0", ...LINKS_OFF));
  });
  it("answers a named SEND with exactly those names, valueless when unknown", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, ...bytes(1, 0, "MTTS", 0, "NOPE", 3, "OSC_HYPERLINKS")))).toEqual(
      env(0, 0, "MTTS", 1, "781", 0, "NOPE", 3, "OSC_HYPERLINKS", 1, "0"),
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
    const withMarkdown = env(0, ...VARS, 3, "MARKDOWN", 1, "1", ...LINKS_OFF);
    expect(sent(sub(n, 39, 1))).toEqual(withMarkdown);
    expect(sent(sub(n, 39, 1, 0, 3))).toEqual(withMarkdown);
    expect(sent(sub(n, 39, 1, 3))).toEqual(env(0, 3, "MARKDOWN", 1, "1", ...LINKS_OFF));
    expect(sent(sub(n, 39, ...bytes(1, 0, "MTTS", 3)))).toEqual(env(0, 0, "MTTS", 1, "781", 3, "MARKDOWN", 1, "1", ...LINKS_OFF));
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

describe("link variables", () => {
  const NAMES = ["OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND", "OSC_HYPERLINKS_PROMPT", "OSC_HYPERLINKS_GMCP", "OSC_HYPERLINKS_LOCAL",
    "OSC_HYPERLINKS_STYLE_BASIC", "OSC_HYPERLINKS_STYLE_STATES", "OSC_HYPERLINKS_TOOLTIP", "OSC_HYPERLINKS_MENU",
    "OSC_HYPERLINKS_VISIBILITY", "OSC_HYPERLINKS_SPOILER", "OSC_HYPERLINKS_DISABLED", "OSC_HYPERLINKS_SELECTION",
    "OSC_HYPERLINKS_COMPACT", "OSC_HYPERLINKS_PRESETS"];
  const on = ["OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND"] as const;
  const request = (...names: string[]) => bytes(1, ...names.flatMap((name) => [3, name]));
  const pair = (name: string, value: string) => [3, name, 1, value];
  const ready = (links?: typeof on) => {
    const n = make({ links });
    ask(n, DO, 39);
    return n;
  };
  it("reports the features the client has as 1 and the others as 0", () => {
    const n = ready(on);
    expect(sent(sub(n, 39, ...request("OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND", "OSC_HYPERLINKS_MENU")))).toEqual(
      env(0, ...pair("OSC_HYPERLINKS", "1"), ...pair("OSC_HYPERLINKS_SEND", "1"), ...pair("OSC_HYPERLINKS_MENU", "0")),
    );
  });
  it("reports every one of the fifteen as 0 with no links option", () => {
    const n = ready();
    expect(sent(sub(n, 39, ...request(...NAMES)))).toEqual(env(0, ...NAMES.flatMap((name) => pair(name, "0"))));
  });
  it("lists MARKDOWN and all fifteen for a bare USERVAR", () => {
    const n = ready(on);
    expect(sent(sub(n, 39, 1, 3))).toEqual(
      env(0, ...pair("MARKDOWN", "0"), ...NAMES.flatMap((name) => pair(name, on.some((o) => o === name) ? "1" : "0"))),
    );
  });
  it("tells the game with INFO, in the order asked, when links go off and on", () => {
    const n = ready(on);
    sub(n, 39, ...request("OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND", "OSC_HYPERLINKS_MENU"));
    const info = (a: string, b: string, c: string) =>
      env(2, ...pair("OSC_HYPERLINKS", a), ...pair("OSC_HYPERLINKS_SEND", b), ...pair("OSC_HYPERLINKS_MENU", c));
    const off = n.setLinks(false);
    expect(off).toHaveLength(1);
    expect(sent(off)).toEqual(info("0", "0", "0"));
    expect(sent(n.setLinks(true))).toEqual(info("1", "1", "0"));
  });
  it("lists all fifteen in INFO after a bare USERVAR, and never MARKDOWN", () => {
    const n = ready(on);
    sub(n, 39, 1, 3);
    expect(sent(n.setLinks(false))).toEqual(env(2, ...NAMES.flatMap((name) => pair(name, "0"))));
  });
  it("leaves out names that are not link names", () => {
    const n = ready(on);
    sub(n, 39, ...bytes(1, 3, "MARKDOWN", 3, "NOPE", 3, "OSC_HYPERLINKS"));
    expect(sent(n.setLinks(false))).toEqual(env(2, ...pair("OSC_HYPERLINKS", "0")));
  });
  it("sends nothing when the game has not asked, and answers 0 afterwards", () => {
    const n = ready(on);
    expect(n.setLinks(false)).toEqual([]);
    expect(sent(sub(n, 39, ...request("OSC_HYPERLINKS")))).toEqual(env(0, ...pair("OSC_HYPERLINKS", "0")));
  });
  it("sends nothing the second time links go off", () => {
    const n = ready(on);
    sub(n, 39, ...request("OSC_HYPERLINKS"));
    expect(n.setLinks(false)).toHaveLength(1);
    expect(n.setLinks(false)).toEqual([]);
  });
  it("sends nothing before NEW-ENVIRON is on", () => {
    const n = make({ links: on });
    expect(n.setLinks(false)).toEqual([]);
  });
});
