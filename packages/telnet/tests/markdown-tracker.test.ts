import { describe, it, expect } from "vitest";
import { AnsiParser } from "../src/ansi.js";
import { LineAssembler } from "../src/lines.js";
import { MarkdownTracker } from "../src/markdown.js";
import type { TrackerEvent } from "../src/markdown.js";
import { LINK_FEATURES, MAX_WAITING } from "../src/constants.js";
import type { LinkFeature } from "../src/constants.js";

const ON = "\x1b]67;1\x1b\\";
const OFF = "\x1b]67;0\x1b\\";

function run(text: string, enabled = true): TrackerEvent[] {
  const tracker = new MarkdownTracker({ enabled });
  return tracker.push(new LineAssembler().push(new AnsiParser().push(text)));
}

describe("MarkdownTracker", () => {
  it("reports a message's lines between open and close", () => {
    expect(run(`Text\n${ON}# Title\n${OFF}After\n`)).toEqual([
      { kind: "line", runs: [{ text: "Text" }], replaces: false },
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "# Title", ranges: [] },
      { kind: "markdown-close", message: 0 },
      { kind: "line", runs: [{ text: "After" }], replaces: false },
    ]);
  });

  it("keeps the rest of a line in the old message after an on sequence in its middle", () => {
    const kinds = run(`${ON}one \x1b]67;1;mark=ok\x1b\\more\ntwo\n${OFF}`).map((e) => [
      e.kind,
      "message" in e ? e.message : undefined,
      "text" in e ? e.text : undefined,
    ]);
    expect(kinds).toEqual([
      ["markdown-open", 0, undefined], ["markdown-line", 0, "one more"], ["markdown-close", 0, undefined],
      ["markdown-open", 1, undefined], ["markdown-line", 1, "two"], ["markdown-close", 1, undefined],
    ]);
  });

  it("reads text after an off sequence as part of its Markdown line", () => {
    expect(run(`${ON}**a**${OFF} b\n*c*\n`)).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "**a** b", ranges: [] },
      { kind: "markdown-close", message: 0 },
      { kind: "line", runs: [{ text: "*c*" }], replaces: false },
    ]);
  });

  it("starts the message at the next line when on arrives in the middle of a plain line", () => {
    expect(run(`abc ${ON}*x*\n*y*\n${OFF}`)).toEqual([
      { kind: "line", runs: [{ text: "abc *x*" }], replaces: false },
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "*y*", ranges: [] },
      { kind: "markdown-close", message: 0 },
    ]);
  });

  it("does not count a colour code as a character of the line", () => {
    expect(run(`\x1b[32m${ON}x\n`)).toEqual([
      { kind: "markdown-open", message: 0 },
      {
        kind: "markdown-line",
        message: 0,
        text: "x",
        ranges: [{ start: 0, length: 1, style: { fg: { kind: "palette", index: 2 } } }],
      },
    ]);
  });

  it("accepts BEL as the terminator", () => {
    expect(run("\x1b]67;1\x07*hi*\n\x1b]67;0\x07")).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "*hi*", ranges: [] },
      { kind: "markdown-close", message: 0 },
    ]);
  });

  it("turns runs into ranges", () => {
    const line = run(`${ON}a\x1b[31mbc\x1b[0m\n`).find((e) => e.kind === "markdown-line");
    expect(line).toMatchObject({ text: "abc", ranges: [{ start: 1, length: 2, style: { fg: { kind: "palette", index: 1 } } }] });
  });

  it("counts range offsets in UTF-16 units", () => {
    const line = run(`${ON}\u{1F600}\x1b[1mb\x1b[0m\n`).find((e) => e.kind === "markdown-line");
    expect(line).toEqual({
      kind: "markdown-line",
      message: 0,
      text: "\u{1F600}b",
      ranges: [{ start: 2, length: 1, style: { bold: true } }],
    });
  });

  it("carries the name, mark and table hints of an on sequence", () => {
    expect(run("\x1b]67;1;id=h1:mark=ok:grid=cols:stripes=rows:rowheaders=1\x1b\\x\n")).toEqual([
      { kind: "markdown-open", message: 0, name: "h1", mark: "ok", table: { grid: "cols", stripes: "rows", rowHeaders: true } },
      { kind: "markdown-line", message: 0, text: "x", ranges: [] },
    ]);
  });

  it("closes the open message when an on sequence arrives while Markdown is on", () => {
    expect(run(`${ON}one\n${ON}two\n${OFF}${OFF}`)).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "one", ranges: [] },
      { kind: "markdown-close", message: 0 },
      { kind: "markdown-open", message: 1 },
      { kind: "markdown-line", message: 1, text: "two", ranges: [] },
      { kind: "markdown-close", message: 1 },
    ]);
  });

  it("ignores a sequence with an unknown first field", () => {
    expect(run(`${ON}a\n\x1b]67;9;x=y\x1b\\b\n`)).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "a", ranges: [] },
      { kind: "markdown-line", message: 0, text: "b", ranges: [] },
    ]);
  });

  it("resolves a change to the most recent message with that name", () => {
    expect(
      run("\x1b]67;1;id=job:mark=busy\x1b\\one\n\x1b]67;1;id=job:mark=busy\x1b\\two\n\x1b]67;0\x1b\\\x1b]67;2;id=job:mark=ok\x1b\\"),
    ).toEqual([
      { kind: "markdown-open", message: 0, name: "job", mark: "busy" },
      { kind: "markdown-line", message: 0, text: "one", ranges: [] },
      { kind: "markdown-close", message: 0 },
      { kind: "markdown-open", message: 1, name: "job", mark: "busy" },
      { kind: "markdown-line", message: 1, text: "two", ranges: [] },
      { kind: "markdown-close", message: 1 },
      { kind: "markdown-change", message: 1, mark: "ok" },
    ]);
  });

  it("reports check, uncheck and a mark of none on a change", () => {
    expect(run("\x1b]67;1;id=a\x1b\\x\n\x1b]67;2;id=a:check=1:uncheck=2:mark=none\x1b\\").slice(2)).toEqual([
      { kind: "markdown-change", message: 0, mark: "none", check: 1, uncheck: 2 },
    ]);
  });

  it("drops a change for an unknown name and for a name with no id", () => {
    expect(run("\x1b]67;1;id=a:mark=busy\x1b\\x\n\x1b]67;0\x1b\\\x1b]67;2;id=b:mark=ok\x1b\\\x1b]67;2;mark=ok\x1b\\")).toEqual([
      { kind: "markdown-open", message: 0, name: "a", mark: "busy" },
      { kind: "markdown-line", message: 0, text: "x", ranges: [] },
      { kind: "markdown-close", message: 0 },
    ]);
  });

  it("drops a change that carries nothing valid", () => {
    expect(
      run("\x1b]67;1;id=a\x1b\\x\n\x1b]67;2;id=a\x1b\\\x1b]67;2;id=a:mark=sparkly\x1b\\\x1b]67;2;id=a:check=1:uncheck=1\x1b\\"),
    ).toEqual([
      { kind: "markdown-open", message: 0, name: "a" },
      { kind: "markdown-line", message: 0, text: "x", ranges: [] },
    ]);
  });

  it("acts on a change in the middle of a line at once and leaves Markdown as it was", () => {
    expect(run(`\x1b]67;1;id=a\x1b\\x\nab\x1b]67;2;id=a:mark=ok\x1b\\cd\ny\n`)).toEqual([
      { kind: "markdown-open", message: 0, name: "a" },
      { kind: "markdown-line", message: 0, text: "x", ranges: [] },
      { kind: "markdown-change", message: 0, mark: "ok" },
      { kind: "markdown-line", message: 0, text: "abcd", ranges: [] },
      { kind: "markdown-line", message: 0, text: "y", ranges: [] },
    ]);
  });

  it("applies a change while Markdown is off", () => {
    expect(run("\x1b]67;1;id=a\x1b\\x\n\x1b]67;0\x1b\\pl\x1b]67;2;id=a:mark=ok\x1b\\ain\n")).toEqual([
      { kind: "markdown-open", message: 0, name: "a" },
      { kind: "markdown-line", message: 0, text: "x", ranges: [] },
      { kind: "markdown-close", message: 0 },
      { kind: "markdown-change", message: 0, mark: "ok" },
      { kind: "line", runs: [{ text: "plain" }], replaces: false },
    ]);
  });

  it("forgets the oldest name after 64", () => {
    const opens = Array.from({ length: 65 }, (_, i) => `\x1b]67;1;id=m${i}\x1b\\x\n`).join("");
    const events = run(`${opens}${OFF}\x1b]67;2;id=m0:mark=ok\x1b\\\x1b]67;2;id=m1:mark=ok\x1b\\`);
    expect(events.filter((e) => e.kind === "markdown-change").map((e) => e.message)).toEqual([1]);
  });

  it("keeps a reused name among the most recent", () => {
    const opens = Array.from({ length: 64 }, (_, i) => `\x1b]67;1;id=m${i}\x1b\\x\n`).join("");
    const events = run(`${opens}\x1b]67;1;id=m0\x1b\\x\n\x1b]67;1;id=extra\x1b\\x\n${OFF}\x1b]67;2;id=m0:mark=ok\x1b\\\x1b]67;2;id=m1:mark=ok\x1b\\`);
    expect(events.filter((e) => e.kind === "markdown-change").map((e) => e.message)).toEqual([64]);
  });

  it("consumes every sequence and reports no Markdown when turned off", () => {
    expect(run(`${ON}# Title\n${OFF}\x1b]67;2;id=a:mark=ok\x1b\\`, false)).toEqual([{ kind: "line", runs: [{ text: "# Title" }], replaces: false }]);
  });

  it("consumes an OSC 67 it cannot read", () => {
    expect(run("\x1b]67;9\x1b\\\x1b]67\x1b\\x\n")).toEqual([{ kind: "line", runs: [{ text: "x" }], replaces: false }]);
  });

  it("passes other OSC sequences on", () => {
    expect(run(`${ON}\x1b]0;Title\x07a\x1b]66;s=2;b\x1b\\b\n`)).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "osc", code: 0, data: "Title", lineStart: true },
      { kind: "osc", code: 66, data: "s=2;b", lineStart: false },
      { kind: "markdown-line", message: 0, text: "ab", ranges: [] },
    ]);
  });

  it("passes a bell on", () => {
    expect(run(`${ON}a\x07b\n`)).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "bell" },
      { kind: "markdown-line", message: 0, text: "ab", ranges: [] },
    ]);
  });

  it("says a prompt is final only when its line began with Markdown on", () => {
    const ansi = new AnsiParser();
    const lines = new LineAssembler();
    const tracker = new MarkdownTracker({ enabled: true });
    expect(tracker.push(lines.push(ansi.push(`${ON}> `)))).toEqual([{ kind: "markdown-open", message: 0 }]);
    expect(tracker.lineIsMarkdown).toBe(true);
    expect(tracker.push(lines.promptMark())).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);

    const plain = new MarkdownTracker({ enabled: true });
    plain.push(new LineAssembler().push(new AnsiParser().push("> ")));
    expect(plain.lineIsMarkdown).toBe(false);

    const midline = new MarkdownTracker({ enabled: true });
    midline.push(new LineAssembler().push(new AnsiParser().push(`> ${ON}`)));
    expect(midline.lineIsMarkdown).toBe(false);

    const off = new MarkdownTracker({ enabled: false });
    off.push(new LineAssembler().push(new AnsiParser().push(`${ON}> `)));
    expect(off.lineIsMarkdown).toBe(false);
  });

  it("applies a waiting sequence when told the line ended", () => {
    const ansi = new AnsiParser();
    const lines = new LineAssembler();
    const tracker = new MarkdownTracker({ enabled: true });
    expect(tracker.push(lines.push(ansi.push(`abc ${ON}`)))).toEqual([]);
    expect(tracker.push(lines.quiet())).toEqual([{ kind: "prompt", runs: [{ text: "abc " }], replaces: false }]);
    lines.cut();
    expect(tracker.lineEnded()).toEqual([{ kind: "markdown-open", message: 0 }]);
    expect(tracker.lineEnded()).toEqual([]);
    expect(tracker.push(lines.push(ansi.push("x\n")))).toEqual([{ kind: "markdown-line", message: 0, text: "x", ranges: [] }]);
  });

  it("closes the message when an off sequence waits for the end of a Markdown prompt", () => {
    const ansi = new AnsiParser();
    const lines = new LineAssembler();
    const tracker = new MarkdownTracker({ enabled: true });
    tracker.push(lines.push(ansi.push(`${ON}HP: **10**${OFF}`)));
    expect(tracker.push(lines.promptMark())).toEqual([{ kind: "prompt", runs: [{ text: "HP: **10**" }], replaces: false }]);
    lines.cut();
    expect(tracker.lineEnded()).toEqual([{ kind: "markdown-close", message: 0 }]);
    expect(tracker.push(lines.push(ansi.push("*c*\n")))).toEqual([{ kind: "line", runs: [{ text: "*c*" }], replaces: false }]);
  });

  it("applies waiting sequences in the order sent", () => {
    expect(run(`x${ON}${OFF}\x1b]67;1;mark=ok\x1b\\\ny\n`)).toEqual([
      { kind: "line", runs: [{ text: "x" }], replaces: false },
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-close", message: 0 },
      { kind: "markdown-open", message: 1, mark: "ok" },
      { kind: "markdown-line", message: 1, text: "y", ranges: [] },
    ]);
  });

  it("keeps the waiting sequences bounded when a line carries a flood of switches", () => {
    const tracker = new MarkdownTracker({ enabled: true });
    const ansi = new AnsiParser();
    const lines = new LineAssembler();
    const flood = Array.from({ length: 200_000 }, (_, i) => (i % 2 === 0 ? OFF : ON)).join("");
    let events: TrackerEvent[] = [];
    expect(() => {
      events = tracker.push(lines.push(ansi.push(`x${flood}\n`)));
    }).not.toThrow();
    expect(events[0]).toEqual({ kind: "line", runs: [{ text: "x" }], replaces: false });
    expect(events.length).toBeLessThanOrEqual(2 * MAX_WAITING + 4);
    expect(events.at(-1)?.kind).toBe("markdown-open");
    expect(tracker.lineIsMarkdown).toBe(true);
  });

  it("applies sequences still waiting before one at the start of a line, when the line was cleared without lineEnded", () => {
    const ansi = new AnsiParser();
    const lines = new LineAssembler();
    const tracker = new MarkdownTracker({ enabled: true });
    expect(tracker.push(lines.push(ansi.push(`abc ${ON}`)))).toEqual([]);
    lines.cut();
    expect(tracker.push(lines.push(ansi.push(`${OFF}x\n`)))).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-close", message: 0 },
      { kind: "line", runs: [{ text: "x" }], replaces: false },
    ]);
  });

  it("opens the message right after the first part of a plain line broken at the length limit", () => {
    const events = run(`${"a".repeat(10)}${ON}${"b".repeat(8190)}\n`);
    expect(events).toEqual([
      { kind: "line", runs: [{ text: "a".repeat(10) + "b".repeat(8182) }], replaces: false },
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "b".repeat(8), ranges: [] },
    ]);
  });

  it("returns nothing from lineEnded when turned off", () => {
    const tracker = new MarkdownTracker({ enabled: false });
    tracker.push(new LineAssembler().push(new AnsiParser().push(`abc ${ON}`)));
    expect(tracker.lineEnded()).toEqual([]);
  });
});

describe("MarkdownTracker links and presets", () => {
  const features = new Set<LinkFeature>(LINK_FEATURES);
  const OPEN = (uri: string): string => `\x1b]8;;${uri}\x1b\\`;
  const END = "\x1b]8;;\x1b\\";
  const C = (value: unknown): string => encodeURIComponent(JSON.stringify(value));
  const lines = (text: string): Extract<TrackerEvent, { kind: "markdown-line" }>[] => {
    const tracker = new MarkdownTracker({ enabled: true });
    const events = tracker.push(new LineAssembler().push(new AnsiParser({ links: features }).push(text)));
    return events.filter((e) => e.kind === "markdown-line");
  };

  it("keeps the key in the ranges and the record in the links", () => {
    const [line] = lines(`${ON}${OPEN("send:look")}look${END}\n${OFF}`);
    expect(line?.ranges).toEqual([{ start: 0, length: 4, style: { link: "l1" } }]);
    expect(line?.links).toEqual({ l1: { action: { kind: "send", command: "look" } } });
  });
  it("does not report presets events or link events as events of its own", () => {
    const tracker = new MarkdownTracker({ enabled: true });
    const kinds = tracker.push(new LineAssembler().push(new AnsiParser({ links: features }).push(`${OPEN("preset:p")}a\n`))).map((e) => e.kind);
    expect(kinds).toEqual(["osc", "line"]);
  });
  it("carries the presets in force on a Markdown line, and none before any definition", () => {
    const p = `preset:p?config=${C({ tooltip: "t" })}`;
    const out = lines(`${ON}one\n${OPEN(p)}two\n${OFF}`);
    expect(out[0]).not.toHaveProperty("presets");
    expect(out[1]?.presets).toEqual({ p: { tooltip: "t" } });
  });
  it("carries a different table after a redefinition", () => {
    const def = (tooltip: string): string => OPEN(`preset:p?config=${C({ tooltip })}`);
    const out = lines(`${ON}${def("a")}one\n${def("b")}two\n${OFF}`);
    expect(out.map((e) => e.presets)).toEqual([{ p: { tooltip: "a" } }, { p: { tooltip: "b" } }]);
  });
});
