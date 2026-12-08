import { describe, it, expect } from "vitest";
import { paletteHex, renderTextRuns } from "../src/text-runs.js";
import type { Color, TextRun } from "@muddown/shared";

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
});
