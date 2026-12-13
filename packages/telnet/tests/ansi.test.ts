import { describe, it, expect } from "vitest";
import { AnsiParser, MAX_CSI, MAX_OSC } from "../src/ansi.js";
import type { AnsiEvent } from "../src/ansi.js";
import type { TextStyle } from "@muddown/shared";
import { LINK_FEATURES } from "../src/constants.js";
import type { LinkFeature } from "../src/constants.js";

const E = "\x1b";
/** Parse, then join adjacent text events that share a style. */
function parse(...chunks: string[]): AnsiEvent[] {
  const p = new AnsiParser();
  const out: AnsiEvent[] = [];
  for (const e of chunks.flatMap((c) => p.push(c))) {
    const last = out[out.length - 1];
    if (e.kind === "text" && last?.kind === "text" && JSON.stringify(last.style) === JSON.stringify(e.style)) {
      out[out.length - 1] = { ...last, text: last.text + e.text };
    } else out.push(e);
  }
  return out;
}
const text = (t: string, style?: TextStyle): AnsiEvent => ({ kind: "text", text: t, style });
const styleOf = (sgr: string) => { const e = parse(`${E}[${sgr}mx`)[0]; return e?.kind === "text" ? e.style : "none"; };

describe("AnsiParser", () => {
  it("styles text and resets", () => {
    expect(parse(`${E}[31mred${E}[0m plain`)).toEqual([text("red", { fg: { kind: "palette", index: 1 } }), text(" plain")]);
  });
  it.each([
    ["1", { bold: true }], ["2", { faint: true }], ["3", { italic: true }], ["4", { underline: true }],
    ["4:3", { underline: true }], ["21", { underline: true }], ["7", { inverse: true }], ["9", { strike: true }],
    ["53", { overline: true }], ["5", undefined], ["8", undefined], ["99", undefined], ["", undefined],
    ["34", { fg: { kind: "palette", index: 4 } }], ["97", { fg: { kind: "palette", index: 15 } }],
    ["41", { bg: { kind: "palette", index: 1 } }], ["100", { bg: { kind: "palette", index: 8 } }],
    ["38;5;208", { fg: { kind: "palette", index: 208 } }], ["38:5:208", { fg: { kind: "palette", index: 208 } }],
    ["48;5;240", { bg: { kind: "palette", index: 240 } }],
    ["38;2;1;2;3", { fg: { kind: "rgb", r: 1, g: 2, b: 3 } }], ["38:2:1:2:3", { fg: { kind: "rgb", r: 1, g: 2, b: 3 } }],
    ["38:2::1:2:3", { fg: { kind: "rgb", r: 1, g: 2, b: 3 } }], ["48;2;9;8;7", { bg: { kind: "rgb", r: 9, g: 8, b: 7 } }],
    ["1;38;5;208", { bold: true, fg: { kind: "palette", index: 208 } }],
    ["38;5;300", undefined], ["38;2;1;2;999", undefined],
    ["38;5;300;1", { bold: true }], ["38;5;1;2", { fg: { kind: "palette", index: 1 }, faint: true }], [";1", { bold: true }], ["38;2;1;2", undefined],
  ])("SGR %s", (sgr, style) => expect(styleOf(sgr)).toEqual(style));
  it.each([
    ["58;2;1;1;3", undefined], ["58;5;4", undefined], ["58;5;4;1", { bold: true }], ["58;2;1;1;3;3", { italic: true }],
    ["58:5:4", undefined], ["58:2::1:1:3", undefined], ["58:5:4;1", { bold: true }],
  ])("SGR %s skips the underline colour", (sgr, style) => expect(styleOf(sgr)).toEqual(style));
  it.each([
    ["1;22", undefined], ["2;22", undefined], ["3;23", undefined], ["4;24", undefined], ["4;4:0", undefined],
    ["7;27", undefined], ["9;29", undefined], ["53;55", undefined], ["31;39", undefined], ["41;49", undefined],
  ])("SGR %s turns the attribute back off", (sgr, style) => expect(styleOf(sgr)).toEqual(style));
  it("keeps the style across a newline", () => {
    expect(parse(`${E}[1ma\nb`)).toEqual([text("a", { bold: true }), { kind: "newline" }, text("b", { bold: true })]);
  });
  it("drops other CSI sequences and control characters", () => {
    expect(parse(`a${E}[2J${E}[10;20Hb\r\x00\x7f\x9bc`)).toEqual([text("abc")]);
  });
  it("drops a private or intermediate CSI ending in m", () => {
    expect(parse(`a${E}[?1mb${E}[>4;1mc${E}[1 md`)).toEqual([text("abcd")]);
  });
  it("abandons a CSI at a character outside the printable range", () => {
    expect(parse(`${E}[1\nb`)).toEqual([{ kind: "newline" }, text("b")]);
  });
  it("drops an OSC on ESC followed by something else and starts a new escape", () => {
    expect(parse(`${E}]8;;u${E}[1mb`)).toEqual([text("b", { bold: true })]);
  });
  it("does not share style objects with the parser", () => {
    const p = new AnsiParser();
    const [a] = p.push(`${E}[1ma`);
    p.push(`${E}[3m`);
    expect(a).toEqual(text("a", { bold: true }));
  });
  it("gives a tab the current style", () => {
    expect(parse(`${E}[1m\t${E}[0m\t`)).toEqual([{ kind: "tab", style: { bold: true } }, { kind: "tab", style: undefined }]);
  });
  it("lets a control character end a bare escape", () => {
    expect(parse("a\x1b\nb")).toEqual([text("a"), { kind: "newline" }, text("b")]);
  });
  it("lets a control character end a charset escape", () => {
    expect(parse("a\x1b(\nb")).toEqual([text("a"), { kind: "newline" }, text("b")]);
  });
  it("clears the style on ESC c", () => {
    expect(parse(`${E}[1mx${E}cy`)).toEqual([text("x", { bold: true }), text("y")]);
  });
  it("resets the style on a bare ESC [ m", () => {
    expect(parse(`${E}[1mx${E}[my`)).toEqual([text("x", { bold: true }), text("y")]);
  });
  it("reports tab and bell", () => expect(parse("a\tb\x07")).toEqual([text("a"), { kind: "tab", style: undefined }, text("b"), { kind: "bell" }]));
  it("reports an OSC ended by ST or BEL and keeps the text it wraps", () => {
    expect(parse(`${E}]8;;https://example.com${E}\\link${E}]8;;\x07${E}]67;1${E}\\`)).toEqual([
      { kind: "osc", code: 8, data: ";https://example.com" }, { kind: "link", key: "l1", uri: "https://example.com", record: null }, text("link", { link: "l1" }),
      { kind: "osc", code: 8, data: ";" }, { kind: "osc", code: 67, data: "1" },
    ]);
  });
  it("drops an OSC with no number", () => expect(parse(`${E}]hello\x07x`)).toEqual([text("x")]));
  it("consumes charset selections and other two-character escapes", () => expect(parse(`${E}(Ba${E}cb`)).toEqual([text("ab")]));
  it("abandons an OSC at its limit and shows what follows", () => {
    expect(parse(`${E}]8;;${"x".repeat(MAX_OSC - 3)}`, "yafter\n")).toEqual([text("yafter"), { kind: "newline" }]);
  });
  it("still accepts an OSC that ends exactly at its limit", () => {
    expect(parse(`${E}]8;;${"x".repeat(MAX_OSC - 3)}\x07z`)).toEqual([
      { kind: "osc", code: 8, data: `;${"x".repeat(MAX_OSC - 3)}` },
      { kind: "link", key: "l1", uri: "x".repeat(MAX_OSC - 3), record: null },
      text("z", { link: "l1" }),
    ]);
  });
  it("abandons a CSI at its limit and shows what follows", () => {
    expect(parse(`${E}[${"1".repeat(MAX_CSI)}`, "2after")).toEqual([text("2after")]);
  });
  it("abandons an OSC at a line feed and still ends the line", () => {
    expect(new AnsiParser().push("a\x1b]67;1;mark=ok\nb")).toEqual([
      { kind: "text", text: "a", style: undefined }, { kind: "newline" }, { kind: "text", text: "b", style: undefined },
    ]);
  });
  it("puts an OSC 8 link key on the runs it covers, across an SGR reset", () => {
    const events = new AnsiParser().push("\x1b]8;;send:x\x1b\\a\x1b[0mb\x1b]8;;\x1b\\c");
    const text = events.filter((e) => e.kind === "text");
    expect(text.map((e) => [e.text, e.style?.link])).toEqual([["a", "l1"], ["b", "l1"], ["c", undefined]]);
  });
  it("gives the same events wherever the text is cut", () => {
    const sample = `a${E}[1;38;5;208mb${E}]8;;u${E}\\c${E}[0m\n${E}(Bd`;
    const whole = parse(sample);
    for (let i = 1; i < sample.length; i++) expect(parse(sample.slice(0, i), sample.slice(i)), `cut at ${i}`).toEqual(whole);
  });
});

const OPEN = (uri: string): string => `\x1b]8;;${uri}\x1b\\`;
const END = "\x1b]8;;\x1b\\";
const all = new Set<LinkFeature>(LINK_FEATURES);
const C = (value: unknown): string => encodeURIComponent(JSON.stringify(value));
const linkOf = (events: AnsiEvent[]) => events.filter((e) => e.kind === "link");
const textsOf = (events: AnsiEvent[]) => events.flatMap((e) => (e.kind === "text" ? [[e.text, e.style?.link]] : []));

describe("AnsiParser links", () => {
  it("gives a link a key and a record, and the key goes on its text", () => {
    const events = new AnsiParser({ links: all }).push(`${OPEN("send:look")}a${END}b`);
    expect(linkOf(events)).toEqual([{ kind: "link", key: "l1", uri: "send:look", record: { action: { kind: "send", command: "look" } } }]);
    expect(events.map((e) => e.kind)).toEqual(["osc", "link", "text", "osc", "text"]);
    expect(textsOf(events)).toEqual([["a", "l1"], ["b", undefined]]);
  });
  it("counts keys for each parser, one for each link, even with the same address", () => {
    const events = new AnsiParser({ links: all }).push(`${OPEN("send:x")}a${END}${OPEN("send:x")}b`);
    expect(linkOf(events).map((e) => e.key)).toEqual(["l1", "l2"]);
    expect(textsOf(events)).toEqual([["a", "l1"], ["b", "l2"]]);
    expect(linkOf(new AnsiParser({ links: all }).push(OPEN("send:x"))).map((e) => e.key)).toEqual(["l1"]);
  });
  it("gives a link with no record a key and a link event with no record", () => {
    const events = new AnsiParser({ links: all }).push(`${OPEN("gmcp:X.Y")}a`);
    expect(linkOf(events)).toEqual([{ kind: "link", key: "l1", uri: "gmcp:X.Y", record: null }]);
    expect(textsOf(events)).toEqual([["a", "l1"]]);
  });
  it("gives a key and no record when no features are given", () => {
    const events = new AnsiParser().push(`${OPEN("send:look")}a`);
    expect(linkOf(events)).toEqual([{ kind: "link", key: "l1", uri: "send:look", record: null }]);
    expect(textsOf(events)).toEqual([["a", "l1"]]);
  });
  it("accepts BEL as the terminator", () => {
    const events = new AnsiParser({ links: all }).push("\x1b]8;;send:look\x07a\x1b]8;;\x07b");
    expect(textsOf(events)).toEqual([["a", "l1"], ["b", undefined]]);
    expect(linkOf(events)).toHaveLength(1);
  });
  it("ends an open link when another opens", () => {
    expect(textsOf(new AnsiParser({ links: all }).push(`${OPEN("send:a")}a${OPEN("send:b")}b`))).toEqual([["a", "l1"], ["b", "l2"]]);
  });
  it("keeps a link across an SGR reset and across pushes", () => {
    const p = new AnsiParser({ links: all });
    p.push(OPEN("send:a"));
    expect(textsOf(p.push("x\x1b[0my"))).toEqual([["x", "l1"], ["y", "l1"]]);
  });
  it("defines a preset: no key, no link event, and a presets event", () => {
    const events = new AnsiParser({ links: all }).push(`${OPEN(`preset:danger?config=${C({ style: { color: "red" } })}`)}a`);
    expect(events.filter((e) => e.kind === "presets")).toEqual([{ kind: "presets", presets: { danger: { style: { color: "red" } } } }]);
    expect(linkOf(events)).toEqual([]);
    expect(textsOf(events)).toEqual([["a", undefined]]);
  });
  it("ends an open link at a preset", () => {
    expect(textsOf(new AnsiParser({ links: all }).push(`${OPEN("send:a")}a${OPEN("preset:p")}b`))).toEqual([["a", "l1"], ["b", undefined]]);
  });
  it("gives a link the preset it names, as defined before it", () => {
    const events = new AnsiParser({ links: all }).push(
      `${OPEN(`preset:p?config=${C({ style: { color: "red" } })}`)}${OPEN("send:a?preset=p")}x${END}`
      + `${OPEN(`preset:p?config=${C({ style: { color: "blue" } })}`)}${OPEN("send:b?preset=p")}y${END}`,
    );
    expect(linkOf(events).map((e) => e.record?.config?.style?.color)).toEqual([{ r: 255, g: 0, b: 0 }, { r: 0, g: 0, b: 255 }]);
  });
  it("does not define a preset without the presets feature", () => {
    const features = new Set<LinkFeature>(["OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND"]);
    const events = new AnsiParser({ links: features }).push(`${OPEN("preset:p")}a`);
    expect(events.filter((e) => e.kind === "presets")).toEqual([]);
    expect(textsOf(events)).toEqual([["a", "l1"]]);
  });
  describe("with links off", () => {
    it("ends an open link at the switch and opens none", () => {
      const p = new AnsiParser({ links: all });
      p.push(`${OPEN("send:a")}a`);
      p.setLinks(false);
      const events = p.push(`b${END}${OPEN("send:x")}c`);
      expect(textsOf(events)).toEqual([["b", undefined], ["c", undefined]]);
      expect(linkOf(events)).toEqual([]);
    });
    it("ends a link open before the switch at the switch, and the next OPEN opens none", () => {
      const p = new AnsiParser({ links: all });
      p.push(`${OPEN("send:a")}a`);
      p.setLinks(false);
      expect(textsOf(p.push(`${OPEN("send:b")}b`))).toEqual([["b", undefined]]);
    });
    it("still defines a preset", () => {
      const p = new AnsiParser({ links: all });
      p.setLinks(false);
      expect(p.push(OPEN(`preset:p?config=${C({ tooltip: "t" })}`)).filter((e) => e.kind === "presets")).toHaveLength(1);
    });
    it("does not skip keys: the next link after switching back gets the next number", () => {
      const p = new AnsiParser({ links: all });
      p.setLinks(false);
      p.push(OPEN("send:x"));
      p.setLinks(true);
      expect(linkOf(p.push(OPEN("send:y"))).map((e) => e.key)).toEqual(["l1"]);
    });
  });
  it("reads a 60,000-character address and abandons a 70,000-character one", () => {
    expect(linkOf(new AnsiParser({ links: all }).push(`${OPEN(`send:${"x".repeat(60_000)}`)}a`))).toHaveLength(1);
    const events = new AnsiParser({ links: all }).push(`${OPEN(`send:${"x".repeat(70_000)}`)}a`);
    expect(linkOf(events)).toEqual([]);
  });
  it("reads a link whose parameters are not empty", () => {
    const events = new AnsiParser({ links: all }).push(`${E}]8;id=7;send:look${E}\\a${END}`);
    expect(linkOf(events)).toEqual([{ kind: "link", key: "l1", uri: "send:look", record: { action: { kind: "send", command: "look" } } }]);
    expect(textsOf(events)).toEqual([["a", "l1"]]);
  });
  it("keeps everything after the parameters' ; as the address, ; included", () => {
    const events = new AnsiParser({ links: all }).push(`${OPEN("send:get sword;wield sword")}a${END}`);
    expect(linkOf(events)).toEqual([
      { kind: "link", key: "l1", uri: "send:get sword;wield sword", record: { action: { kind: "send", command: "get sword;wield sword" } } },
    ]);
  });
  describe("a broken OSC 8 ends the open link", () => {
    const after = (broken: string): (string | undefined)[][] =>
      textsOf(new AnsiParser({ links: all }).push(`${OPEN("send:a")}a${broken}b`));
    it("abandoned at a line feed", () => {
      expect(after(`${E}]8;;send:x\n`)).toEqual([["a", "l1"], ["b", undefined]]);
    });
    it("abandoned at its limit", () => {
      const texts = after(`${E}]8;;send:${"x".repeat(MAX_OSC)}`);
      expect(texts[0]).toEqual(["a", "l1"]);
      expect(texts.slice(1).every(([, key]) => key === undefined)).toBe(true);
    });
    it("abandoned at an ESC not followed by \\", () => {
      expect(after(`${E}]8;;send:x${E}[0m`)).toEqual([["a", "l1"], ["b", undefined]]);
    });
    it("abandoned with no ;", () => {
      expect(after(`${E}]8\n`)).toEqual([["a", "l1"], ["b", undefined]]);
    });
    it("abandoned with its code written 08", () => {
      expect(after(`${E}]08;;send:x\n`)).toEqual([["a", "l1"], ["b", undefined]]);
    });
    it("whole, with its code written 08", () => {
      expect(after(`${E}]08;;${E}\\`)).toEqual([["a", "l1"], ["b", undefined]]);
    });
    it("but an abandoned OSC with another code leaves it open", () => {
      expect(after(`${E}]80;;send:x\n`)).toEqual([["a", "l1"], ["b", "l1"]]);
      expect(after(`${E}]18;x\n`)).toEqual([["a", "l1"], ["b", "l1"]]);
    });
    it("with only one ;", () => {
      expect(after(`${E}]8;${E}\\`)).toEqual([["a", "l1"], ["b", undefined]]);
    });
    it("with no ;", () => {
      expect(after(`${E}]8${E}\\`)).toEqual([["a", "l1"], ["b", undefined]]);
    });
    it("and a well-formed link after it opens and closes as usual", () => {
      const events = new AnsiParser({ links: all }).push(`${OPEN("send:a")}a${E}]8;${E}\\b${OPEN("send:c")}c${END}d`);
      expect(textsOf(events)).toEqual([["a", "l1"], ["b", undefined], ["c", "l2"], ["d", undefined]]);
    });
  });
  it("ends the open link at RIS (ESC c)", () => {
    expect(textsOf(new AnsiParser({ links: all }).push(`${OPEN("send:a")}a${E}cb`))).toEqual([["a", "l1"], ["b", undefined]]);
  });
});
