import { describe, it, expect } from "vitest";
import { paletteHex, renderTextRuns } from "../src/text-runs.js";
import type { Color, LinkTable, TextRun } from "@muddown/shared";

const line = (...runs: TextRun[]) => renderTextRuns([runs]);

describe("paletteHex", () => {
  it.each([[16, "#000000"], [208, "#ff8700"], [231, "#ffffff"], [232, "#080808"], [255, "#eeeeee"]])("%i → %s", (n, hex) =>
    expect(paletteHex(n)).toBe(hex));
});

describe("renderTextRuns", () => {
  it("renders plain text without a span", () => expect(line({ text: "hi" })).toBe('<div class="term-line">hi</div>'));
  it("renders an empty line as a break", () => expect(renderTextRuns([[]])).toBe('<div class="term-line"><br></div>'));
  it("renders a line of only empty runs as a break", () => expect(line({ text: "" }, { text: "", style: { bold: true } })).toBe('<div class="term-line"><br></div>'));
  it("uses classes for the 16 base colours and attributes", () => {
    expect(line({ text: "x", style: { fg: { kind: "palette", index: 9 }, bg: { kind: "palette", index: 0 }, bold: true, underline: true } }))
      .toBe('<div class="term-line"><span class="fg-9 bg-0 term-bold term-underline">x</span></div>');
  });
  it("uses inline colours for the rest", () => {
    expect(line({ text: "x", style: { fg: { kind: "palette", index: 208 }, bg: { kind: "rgb", r: 1, g: 2, b: 255 } } }))
      .toBe('<div class="term-line"><span style="color:#ff8700;background-color:#0102ff">x</span></div>');
  });
  it("swaps colours for inverse", () => {
    expect(line({ text: "x", style: { fg: { kind: "palette", index: 1 }, inverse: true } }))
      .toBe('<div class="term-line"><span class="bg-1 term-inverse">x</span></div>');
  });
  it("escapes game text", () => {
    expect(line({ text: `<img src=x onerror="alert(1)"> & [x](cmd:drop all)` }))
      .toBe('<div class="term-line">&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; [x](cmd:drop all)</div>');
  });
  it("ignores a colour whose numbers are out of range or not integers", () => {
    const bad: Color[] = [{ kind: "palette", index: 256 }, { kind: "palette", index: 1.5 }, { kind: "rgb", r: -1, g: 0, b: 0 }, { kind: "rgb", r: 0, g: 0, b: Number.NaN }];
    for (const fg of bad) expect(line({ text: "x", style: { fg } }), JSON.stringify(fg)).toBe('<div class="term-line">x</div>');
  });
  it("ignores an invalid colour before the inverse swap", () => {
    expect(line({ text: "x", style: { fg: { kind: "palette", index: 999 }, bg: { kind: "palette", index: 2 }, inverse: true } }))
      .toBe('<div class="term-line"><span class="fg-2 term-inverse">x</span></div>');
  });
  it("never draws an OSC 8 address", () => {
    const html = renderTextRuns([[{ text: "x", style: { link: "javascript:alert(1)" } }]]);
    expect(html).not.toContain("javascript");
    expect(html).not.toContain("<a");
  });

  describe("links", () => {
    const table: LinkTable = { l1: { action: { kind: "send", command: "look" } } };
    const red: Color = { kind: "palette", index: 1 };
    const green: Color = { kind: "palette", index: 2 };
    it("wraps runs of one key, whatever their colours, in one span", () => {
      const html = renderTextRuns([[{ text: "a" }, { text: "b", style: { link: "l1", fg: red } }, { text: "c", style: { link: "l1", fg: green } }, { text: "d" }]], table);
      expect(html).toBe('<div class="term-line">a<span class="osc-link" data-link="l1"><span class="fg-1">b</span><span class="fg-2">c</span></span>d</div>');
    });
    it("does not wrap a key with no record, or any key with no table", () => {
      const runs: TextRun[][] = [[{ text: "x", style: { link: "l2" } }]];
      expect(renderTextRuns(runs, table)).toBe('<div class="term-line">x</div>');
      expect(renderTextRuns([[{ text: "x", style: { link: "l1" } }]])).toBe('<div class="term-line">x</div>');
    });
    it("does not read a key that is a property of every object", () => {
      expect(renderTextRuns([[{ text: "x", style: { link: "constructor" } }]], table)).toBe('<div class="term-line">x</div>');
    });
    it("gives a link over two lines one span on each", () => {
      const run: TextRun = { text: "x", style: { link: "l1" } };
      expect(renderTextRuns([[run], [run]], table)).toBe(
        '<div class="term-line"><span class="osc-link" data-link="l1">x</span></div><div class="term-line"><span class="osc-link" data-link="l1">x</span></div>');
    });
    it("escapes a key", () => {
      const key = 'x" onmouseover="alert(1)';
      const html = renderTextRuns([[{ text: "x", style: { link: key } }]], { [key]: { action: { kind: "local" } } });
      expect(html).toBe('<div class="term-line"><span class="osc-link" data-link="x&quot; onmouseover=&quot;alert(1)">x</span></div>');
    });
    it("never produces an a element or an href", () => {
      const html = renderTextRuns([[{ text: "x", style: { link: "l1" } }]], { l1: { action: { kind: "web", url: "https://example.com/" } } });
      expect(html).not.toContain("href");
      expect(html).not.toContain("<a");
    });
  });
});
