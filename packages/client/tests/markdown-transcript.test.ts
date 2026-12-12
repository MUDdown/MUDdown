import { describe, it, expect } from "vitest";
import type { ServerMessage, UpdateMessage } from "@muddown/shared";
import { MarkdownTranscript } from "../src/markdown-transcript.js";
import type { LinkFeature } from "@muddown/telnet";
import { LINK_FEATURES } from "@muddown/telnet";
import { stepsToHtml } from "../src/markdown-html.js";

const narrative = (id: string, muddown: string, meta: ServerMessage["meta"] = {}): ServerMessage => ({ v: 1, id, type: "narrative", timestamp: "t", muddown, meta });
const update = (target: string, change: object): UpdateMessage => ({ v: 1, id: "u", type: "update", timestamp: "t", muddown: "", meta: { update: { target, ...change } } });

describe("MarkdownTranscript", () => {
  it("adds a continuing part to the same block when nothing was shown between", () => {
    const t = new MarkdownTranscript({ links: "none" });
    expect(t.part(narrative("m1", "| a |\n|---|", { mark: "busy" }))).toMatchObject({ message: "m1", first: true, sameBlock: false, mark: "busy" });
    const next = t.part(narrative("m2", "| 1 |", { continues: "m1" }));
    expect(next).toMatchObject({ message: "m1", first: false, sameBlock: true });
    expect(next.steps).toEqual([{ op: "leaf", html: '<tr class="md-line"><td>1</td></tr>' }]);
  });

  it("starts a new block after a prompt and ends the table", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "- a\n| h |\n|---|"));
    t.shown("prompt");
    expect(stepsToHtml(t.part(narrative("m2", "| 1 |", { continues: "m1" })).steps)).toBe('<p class="md-line">| 1 |</p>');
  });

  it("keeps a table across something that is not a prompt, in a new block", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "| h |\n|---|"));
    t.shown("other");
    const next = t.part(narrative("m2", "| 1 |", { continues: "m1" }));
    expect(next.sameBlock).toBe(false);
    expect(stepsToHtml(next.steps)).toBe('<table class="md-table"><tbody><tr class="md-line"><td>1</td></tr></tbody></table>');
  });

  it("starts a new block when one would pass 1,000 lines", () => {
    const t = new MarkdownTranscript({ links: "none" });
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
    t.part(narrative("m1", lines(200)));
    const parts = ["m2", "m3", "m4", "m5", "m6"].map((id) => t.part(narrative(id, lines(200), { continues: "m1" })));
    expect(parts.map((part) => part.sameBlock)).toEqual([true, true, true, true, false]);
  });

  it("drops an invalid mark", () => {
    expect(new MarkdownTranscript({ links: "none" }).part(narrative("m1", "x", { mark: 'ok"><script>' }))).not.toHaveProperty("mark");
  });

  it("reports only the tasks a message has", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "- [ ] one\n- [x] two"));
    expect(t.change(update("m1", { check: [1, 3], uncheck: [2], mark: "ok" }))).toEqual({ message: "m1", mark: "ok", tasks: [{ task: 1, done: true }, { task: 2, done: false }] });
  });

  it("knows nothing of an unknown or forgotten message", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "- [ ] one"));
    t.forget("m1");
    expect(t.change(update("m1", { check: [1] }))).toBeNull();
    expect(t.change(update("nope", { mark: "ok" }))).toBeNull();
  });

  it("counts tasks across the parts of a message", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "- [ ] a"));
    const next = t.part(narrative("m2", "- [ ] b", { continues: "m1" }));
    expect(t.change(update("m1", { check: [2] }))).toEqual({ message: "m1", tasks: [{ task: 2, done: true }] });
    expect(stepsToHtml(next.steps)).toContain('data-task="2"');
  });

  it("starts a new message for a part that continues another message", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "- [ ] a"));
    t.part(narrative("m2", "- [ ] b"));
    const stray = t.part(narrative("m3", "- [ ] c", { continues: "m1", mark: "warn" }));
    expect(stray).toMatchObject({ message: "m3", first: true, sameBlock: false, mark: "warn" });
    expect(stepsToHtml(stray.steps)).toContain('data-task="1"');
    expect(t.change(update("m1", { check: [1, 2] }))).toEqual({ message: "m1", tasks: [{ task: 1, done: true }] });
    expect(t.change(update("m2", { uncheck: [1] }))).toEqual({ message: "m2", tasks: [{ task: 1, done: false }] });
  });

  it("keeps the mark of a first part only", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "a"));
    expect(t.part(narrative("m2", "b", { continues: "m1", mark: "ok" }))).not.toHaveProperty("mark");
  });

  it("reads a narrative envelope with no meta", () => {
    const t = new MarkdownTranscript({ links: "none" });
    const part = t.part({ v: 1, id: "m1", type: "narrative", timestamp: "t", muddown: "**a**" });
    expect(part).toMatchObject({ message: "m1", first: true, sameBlock: false });
    expect(part).not.toHaveProperty("mark");
    expect(stepsToHtml(part.steps)).toBe('<p class="md-line"><strong>a</strong></p>');
  });

  it("reads an envelope of one empty line as one blank line", () => {
    const part = new MarkdownTranscript({ links: "none" }).part(narrative("m1", ""));
    expect(part.results).toEqual([{ lines: [{ kind: "blank" }] }]);
  });

  it("returns what the reader returned, line by line", () => {
    const part = new MarkdownTranscript({ links: "none" }).part(narrative("m1", "# A\n```\n"));
    expect(part.results).toEqual([{ lines: [{ kind: "heading", level: 1, text: "A" }] }, { lines: [] }, { lines: [{ kind: "code", text: "", first: true }] }]);
  });

  it("styles the text with valid styles", () => {
    const part = new MarkdownTranscript({ links: "none" }).part(narrative("m1", "ab\ncd", {
      styles: [[{ start: 0, length: 1, style: { fg: { kind: "palette", index: 1 } } }], []],
    }));
    expect(stepsToHtml(part.steps)).toBe('<p class="md-line"><span class="fg-1">a</span>b</p><p class="md-line">cd</p>');
  });

  it("ignores malformed styles and still draws the text", () => {
    const red = { fg: { kind: "palette", index: 1 } };
    const malformed: unknown[] = [
      null,
      "styles",
      {},
      [[{ start: 0, length: 1, style: red }]],                                   // one array for two lines
      [[{ start: 0, length: 1, style: red }], [], []],                            // three arrays for two lines
      [null, []],                                                                 // a null entry
      [[null], []],                                                               // a null range
      [[{ start: "0", length: 1, style: red }], []],                              // a string start
      [[{ start: 0, length: -1, style: red }], []],                               // a negative length
      [[{ start: 0.5, length: 1, style: red }], []],                              // a fraction
      [[{ start: 0, length: Number.POSITIVE_INFINITY, style: red }], []],         // an endless length
      [[{ start: 0, length: 1, style: null }], []],                               // a null style
      [[{ start: 0, length: 1, style: "red" }], []],                              // a string style
      [[{ start: 0, length: 1 }], []],                                            // no style
      ["[]", []],                                                                 // a string entry
    ];
    for (const styles of malformed) {
      const t = new MarkdownTranscript({ links: "none" });
      const part = t.part(narrative("m1", "ab\ncd", { styles }));
      expect(stepsToHtml(part.steps)).toBe('<p class="md-line">ab</p><p class="md-line">cd</p>');
    }
  });

  it("keeps the table hints it knows and ignores malformed ones", () => {
    const draw = (table: unknown) => stepsToHtml(new MarkdownTranscript({ links: "none" }).part(narrative("m1", "| a |\n|---|\n| 1 |", { table })).steps);
    const body = '<thead><tr class="md-line"><th scope="col">a</th></tr></thead><tbody><tr class="md-line"><td>1</td></tr></tbody></table>';
    expect(draw({ grid: "all", stripes: "rows" })).toBe(`<table class="md-table" data-grid="all" data-stripes="rows">${body}`);
    expect(draw({ grid: "every", stripes: "rows", rowHeaders: "yes" })).toBe(`<table class="md-table" data-stripes="rows">${body}`);
    expect(draw({ rowHeaders: true })).toBe(
      '<table class="md-table"><thead><tr class="md-line"><th scope="col">a</th></tr></thead><tbody><tr class="md-line"><th scope="row">1</th></tr></tbody></table>');
    for (const table of [null, "all", 3, ["all"]]) expect(draw(table)).toBe(`<table class="md-table">${body}`);
  });

  it("removes the placeholder from the previous block when a summary replaces one shown before a prompt", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "<details>"));
    t.shown("prompt");
    const next = t.part(narrative("m2", "<summary>s</summary>", { continues: "m1" }));
    expect(next.sameBlock).toBe(false);
    expect(next.results[0].replacesLast).toBe(true);
    expect(next.steps[0]).toEqual({ op: "dropPrevious" });
    expect(next.steps).not.toContainEqual({ op: "drop" });
  });

  it("removes a header row from the previous block when its delimiter row arrives after something else was shown", () => {
    const t = new MarkdownTranscript({ links: "none" });
    const head = t.part(narrative("m1", "| a | b |"));
    expect(head.steps).toEqual([{ op: "leaf", html: '<p class="md-line">| a | b |</p>' }]);
    t.shown("other");
    const next = t.part(narrative("m2", "|---|---|\n| 1 | 2 |", { continues: "m1" }));
    expect(next.sameBlock).toBe(false);
    expect(next.steps).toEqual([
      { op: "dropPrevious" },
      { op: "open", tag: "table", attrs: { class: "md-table" } },
      { op: "open", tag: "thead" },
      { op: "leaf", html: '<tr class="md-line"><th scope="col">a</th><th scope="col">b</th></tr>' },
      { op: "close" },
      { op: "open", tag: "tbody" },
      { op: "leaf", html: '<tr class="md-line"><td>1</td><td>2</td></tr>' },
    ]);
  });

  it("drops the summary it replaces within one block", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "<details>"));
    const next = t.part(narrative("m2", "<summary>s</summary>", { continues: "m1" }));
    expect(next.sameBlock).toBe(true);
    expect(next.steps[0]).toEqual({ op: "drop" });
  });

  it("reports a mark of none and ignores an unknown mark", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "a", { mark: "busy" }));
    expect(t.change(update("m1", { mark: "none" }))).toEqual({ message: "m1", mark: "none", tasks: [] });
    expect(t.change(update("m1", { mark: "sparkly" }))).toEqual({ message: "m1", tasks: [] });
  });

  it("ignores a task named in both check and uncheck, and task numbers that are not tasks", () => {
    const t = new MarkdownTranscript({ links: "none" });
    t.part(narrative("m1", "- [ ] one\n- [ ] two\n- [ ] three"));
    expect(t.change(update("m1", { check: [3, 1, 1, 0, -1, 1.5, "2"], uncheck: [2, 3] }))).toEqual({ message: "m1", tasks: [{ task: 1, done: true }, { task: 2, done: false }] });
    expect(t.change(update("m1", { check: "1", uncheck: null }))).toEqual({ message: "m1", tasks: [] });
  });

  describe("links from a telnet game", () => {
    const features = new Set<LinkFeature>(LINK_FEATURES);
    const without = (name: LinkFeature) => new Set(LINK_FEATURES.filter((f) => f !== name));
    const transcript = (set: ReadonlySet<LinkFeature> = features) => new MarkdownTranscript({ links: "osc8", features: set });

    it("records and keys a Markdown link", () => {
      const part = transcript().part(narrative("m1", "[look](<send:look>)"));
      expect(stepsToHtml(part.steps)).toBe('<p class="md-line"><span class="osc-link md-link" data-link="md1">look</span></p>');
      expect(part.links).toEqual({ md1: { action: { kind: "send", command: "look" } } });
    });
    it("counts keys across parts", () => {
      const t = transcript();
      t.part(narrative("m1", "[a](<send:a>)"));
      const next = t.part(narrative("m2", "[b](<send:b>) [c](<send:c>)"));
      expect(Object.keys(next.links)).toEqual(["md2", "md3"]);
    });
    it("makes the title the tooltip, and lets a tooltip in the configuration take its place", () => {
      const part = transcript().part(narrative("m1", '[x](<send:x> "Tip") [y](<send:y?config=%7B%22tooltip%22%3A%22Own%22%7D> "Tip")'));
      expect(part.links.md1.config?.tooltip).toBe("Tip");
      expect(part.links.md2.config?.tooltip).toBe("Own");
    });
    it("drops the title when the tooltip variable is not reported", () => {
      const part = transcript(without("OSC_HYPERLINKS_TOOLTIP")).part(narrative("m1", '[x](<send:x> "Tip")'));
      expect(part.links.md1.config?.tooltip).toBeUndefined();
    });
    it("reads a preset from the envelope that holds the link", () => {
      const t = transcript();
      const first = t.part(narrative("m1", "[x](<send:x?preset=danger>)", { presets: { danger: { tooltip: "One" } } }));
      const second = t.part(narrative("m2", "[x](<send:x?preset=danger>)", { presets: { danger: { tooltip: "Two" } } }));
      expect(first.links.md1.config?.tooltip).toBe("One");
      expect(second.links.md2.config?.tooltip).toBe("Two");
    });
    it("holds the records of OSC 8 keys in the styles", () => {
      const record = { action: { kind: "send" as const, command: "look" } };
      const part = transcript().part(narrative("m1", "abc", { styles: [[{ start: 0, length: 3, style: { link: "l1" } }]], links: { l1: record, l2: record } }));
      expect(stepsToHtml(part.steps)).toBe('<p class="md-line"><span class="osc-link" data-link="l1">abc</span></p>');
      expect(part.links).toEqual({ l1: record });
    });
    it("keeps the OSC 8 link of a table header redrawn by a later envelope", () => {
      const record = { action: { kind: "send" as const, command: "look" } };
      const t = transcript();
      t.part(narrative("m1", "| ab |", { styles: [[{ start: 2, length: 2, style: { link: "l1" } }]], links: { l1: record } }));
      const next = t.part(narrative("m2", "|---|", { continues: "m1" }));
      expect(stepsToHtml(next.steps)).toContain('<span class="osc-link" data-link="l1">ab</span>');
      expect(next.links).toEqual({ l1: record });
    });
    it("has no links under another policy", () => {
      expect(new MarkdownTranscript({ links: "none" }).part(narrative("m1", "[x](<send:x>)")).links).toEqual({});
    });
  });
});
