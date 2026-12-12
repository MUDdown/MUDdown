import { describe, it, expect } from "vitest";
import { LineAssembler, MAX_LINE } from "../src/lines.js";
import { AnsiParser } from "../src/ansi.js";
import type { AnsiEvent } from "../src/ansi.js";
import type { LinkRecord, TextStyle } from "@muddown/shared";

const t = (text: string, style?: TextStyle): AnsiEvent => ({ kind: "text", text, style });
const nl: AnsiEvent = { kind: "newline" };
const bold = { bold: true } as const;

describe("LineAssembler", () => {
  it("emits a line at each newline, merging runs of one style", () => {
    const a = new LineAssembler();
    expect(a.push([t("He"), t("llo "), t("world", bold), nl, nl])).toEqual([
      { kind: "line", runs: [{ text: "Hello " }, { text: "world", style: bold }], replaces: false },
      { kind: "line", runs: [], replaces: false },
    ]);
  });
  it("emits a prompt on a prompt mark, once", () => {
    const a = new LineAssembler();
    a.push([t("> ")]);
    expect(a.promptMark()).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
    expect(a.promptMark()).toEqual([]);
    expect(a.quiet()).toEqual([]);
  });
  it("emits nothing for a prompt mark or quiet with no pending text", () => {
    const a = new LineAssembler();
    expect([...a.promptMark(), ...a.quiet()]).toEqual([]);
  });
  it("replaces a prompt that turns out to be the start of a longer line", () => {
    const a = new LineAssembler();
    a.push([t("Loading")]);
    expect(a.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "Loading" }], replaces: false }]);
    expect(a.push([t("...")])).toEqual([]);
    expect(a.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "Loading..." }], replaces: true }]);
    expect(a.push([t(" done"), nl])).toEqual([{ kind: "line", runs: [{ text: "Loading... done" }], replaces: true }]);
  });
  it("starts a fresh line after the player sends input", () => {
    const a = new LineAssembler();
    a.push([t("> ")]);
    a.promptMark();
    expect(a.inputSent()).toEqual([]);
    expect(a.push([t("You look around."), nl])).toEqual([{ kind: "line", runs: [{ text: "You look around." }], replaces: false }]);
  });
  it("emits text still waiting when the player sends input", () => {
    const a = new LineAssembler();
    a.push([t("Name: ")]);
    expect(a.inputSent()).toEqual([{ kind: "prompt", runs: [{ text: "Name: " }], replaces: false }]);
    expect(a.push([t("ok"), nl])).toEqual([{ kind: "line", runs: [{ text: "ok" }], replaces: false }]);
  });
  it("replaces a shown prompt that grew before the player sent input", () => {
    const a = new LineAssembler();
    a.push([t("Na")]);
    a.quiet();
    a.push([t("me: ")]);
    expect(a.inputSent()).toEqual([{ kind: "prompt", runs: [{ text: "Name: " }], replaces: true }]);
  });
  it("expands a tab to the next multiple of eight", () => {
    const a = new LineAssembler();
    expect(a.push([t("abc"), { kind: "tab", style: undefined }, t("d"), nl])).toEqual([{ kind: "line", runs: [{ text: "abc     d" }], replaces: false }]);
  });
  it("breaks a line that never ends", () => {
    const a = new LineAssembler();
    const out = a.push([t("x".repeat(MAX_LINE + 5))]);
    expect(out).toEqual([{ kind: "line", runs: [{ text: "x".repeat(MAX_LINE) }], replaces: false }]);
    expect(a.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "xxxxx" }], replaces: false }]);
  });
  it("passes bell and osc through", () => {
    const a = new LineAssembler();
    expect(a.push([{ kind: "bell" }, { kind: "osc", code: 67, data: "1" }])).toEqual([{ kind: "bell" }, { kind: "osc", code: 67, data: "1", lineStart: true }]);
  });
  it("pads a tab with no style after a reset", () => {
    const a = new LineAssembler();
    expect(a.push([t("Score", { bg: { kind: "palette", index: 4 } }), { kind: "tab", style: undefined }, t("100"), nl])).toEqual([
      { kind: "line", runs: [{ text: "Score", style: { bg: { kind: "palette", index: 4 } } }, { text: "   100" }], replaces: false },
    ]);
  });
  it("pads a tab at the start of a line with the active style", () => {
    const a = new LineAssembler();
    expect(a.push([{ kind: "tab", style: bold }, t("ab", bold), nl])).toEqual([
      { kind: "line", runs: [{ text: "        ab", style: bold }], replaces: false },
    ]);
  });
  it("never splits a surrogate pair at a limit break", () => {
    const a = new LineAssembler();
    const out = a.push([t("x".repeat(MAX_LINE - 1) + "\u{1F600}yy")]);
    expect(out).toEqual([{ kind: "line", runs: [{ text: "x".repeat(MAX_LINE - 1) }], replaces: false }]);
    expect(a.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "\u{1F600}yy" }], replaces: false }]);
  });
  it("splits a long styled text across several breaks, keeping styles", () => {
    const a = new LineAssembler();
    const out = a.push([t("a"), t("b".repeat(MAX_LINE * 2), bold)]);
    expect(out).toEqual([
      { kind: "line", runs: [{ text: "a" }, { text: "b".repeat(MAX_LINE - 1), style: bold }], replaces: false },
      { kind: "line", runs: [{ text: "b".repeat(MAX_LINE), style: bold }], replaces: false },
    ]);
    expect(a.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "b", style: bold }], replaces: false }]);
  });
  it("marks a limit-break line as replacing when its text was shown as a prompt", () => {
    const a = new LineAssembler();
    a.push([t("x")]);
    a.quiet();
    expect(a.push([t("y".repeat(MAX_LINE))])).toEqual([
      { kind: "line", runs: [{ text: "x" + "y".repeat(MAX_LINE - 1) }], replaces: true },
    ]);
  });
  it("does not mutate runs it already emitted", () => {
    const a = new LineAssembler();
    a.push([t("ab")]);
    const [first] = a.quiet();
    a.push([t("cd")]);
    a.quiet();
    expect(first).toEqual({ kind: "prompt", runs: [{ text: "ab" }], replaces: false });
  });
  it("says whether an OSC came before the line's first character", () => {
    const out = new LineAssembler().push(new AnsiParser().push("\x1b[31m\x1b]67;1\x1b\\ab\x1b]67;0\x1b\\\n"));
    expect(out.filter((e) => e.kind === "osc").map((e) => e.lineStart)).toEqual([true, false]);
  });
  it("counts a prompt shown after a quiet wait as the line's characters until a cut", () => {
    const lines = new LineAssembler();
    lines.push(new AnsiParser().push("> "));
    lines.quiet();
    expect(lines.push(new AnsiParser().push("\x1b]67;1\x07"))).toEqual([{ kind: "osc", code: 67, data: "1", lineStart: false }]);
    lines.cut();
    expect(lines.push(new AnsiParser().push("\x1b]67;1\x07"))).toEqual([{ kind: "osc", code: 67, data: "1", lineStart: true }]);
  });
  it("counts an OSC right after a prompt mark as at line start, until the next character", () => {
    const lines = new LineAssembler();
    lines.push(new AnsiParser().push("> "));
    lines.promptMark();
    expect(lines.push(new AnsiParser().push("\x1b]67;1\x07"))).toEqual([{ kind: "osc", code: 67, data: "1", lineStart: true }]);
    lines.push(new AnsiParser().push("x"));
    expect(lines.push(new AnsiParser().push("\x1b]67;1\x07"))).toEqual([{ kind: "osc", code: 67, data: "1", lineStart: false }]);
  });
  it("does not merge runs whose styles differ only in their link", () => {
    expect(new LineAssembler().push([t("a", { bold: true, link: "send:x" }), t("b", bold), nl])).toEqual([
      { kind: "line", runs: [{ text: "a", style: { bold: true, link: "send:x" } }, { text: "b", style: bold }], replaces: false },
    ]);
  });
  it("starts a new line after a cut", () => {
    const lines = new LineAssembler();
    lines.push(new AnsiParser().push("> "));
    expect(lines.quiet()).toHaveLength(1);
    lines.cut();
    expect(lines.push(new AnsiParser().push("rest\n"))).toEqual([{ kind: "line", runs: [{ text: "rest" }], replaces: false }]);
  });
});

describe("LineAssembler links", () => {
  const send = (command: string): LinkRecord => ({ action: { kind: "send", command } });
  const link = (key: string, record: LinkRecord | null): AnsiEvent => ({ kind: "link", key, uri: "u", record });
  const END = "\x1b]8;;\x1b\\";

  it("gives a line the records of the keys its runs hold", () => {
    const a = new LineAssembler();
    const out = a.push([link("l1", send("a")), t("x", { link: "l1" }), link("l2", send("b")), t("y", { link: "l2" }), nl]);
    expect(out.filter((e) => e.kind === "line")).toEqual([
      { kind: "line", runs: [{ text: "x", style: { link: "l1" } }, { text: "y", style: { link: "l2" } }], replaces: false, links: { l1: send("a"), l2: send("b") } },
    ]);
  });
  it("passes link events through, before the text", () => {
    const a = new LineAssembler();
    expect(a.push([link("l1", null), t("x", { link: "l1" })]).map((e) => e.kind)).toEqual(["link"]);
  });
  it("puts a link's record on both lines it spans", () => {
    const a = new LineAssembler();
    const lines = a.push([link("l1", send("a")), t("x", { link: "l1" }), nl, t("y", { link: "l1" }), nl]).filter((e) => e.kind === "line");
    expect(lines.map((e) => e.links)).toEqual([{ l1: send("a") }, { l1: send("a") }]);
  });
  it("does not carry the record of a link that has ended", () => {
    const a = new LineAssembler();
    const lines = a.push([link("l1", send("a")), t("x", { link: "l1" }), nl, t("y"), nl]).filter((e) => e.kind === "line");
    expect(lines[1]).not.toHaveProperty("links");
  });
  it("carries a link's record across a forced break at the line limit", () => {
    const a = new LineAssembler();
    const lines = a.push([link("l1", send("a")), t("x".repeat(MAX_LINE + 3), { link: "l1" }), nl]).filter((e) => e.kind === "line");
    expect(lines.map((e) => e.links)).toEqual([{ l1: send("a") }, { l1: send("a") }]);
  });
  it("leaves links off a line with only a recordless key", () => {
    const a = new LineAssembler();
    const [, line] = a.push([link("l1", null), t("x", { link: "l1" }), nl]);
    expect(line).not.toHaveProperty("links");
  });
  it("gives a prompt its links", () => {
    const a = new LineAssembler();
    a.push([link("l1", send("a")), t("> ", { link: "l1" })]);
    expect(a.promptMark()).toEqual([{ kind: "prompt", runs: [{ text: "> ", style: { link: "l1" } }], replaces: false, links: { l1: send("a") } }]);
  });
  it("works from the parser's own events", () => {
    const p = new AnsiParser({ links: new Set(["OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND"]) });
    const lines = new LineAssembler().push(p.push(`\x1b]8;;send:go\x1b\\a${END}b\n`)).filter((e) => e.kind === "line");
    expect(lines[0]?.links).toEqual({ l1: send("go") });
  });
});
