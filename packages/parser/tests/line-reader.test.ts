import { describe, it, expect } from "vitest";
import { LineReader } from "../src/index.js";

describe("LineReader", () => {
  it("carries a colour past a block marker", () => {          // the vector color-before-block-marker, by hand
    const red = { fg: { kind: "palette", index: 1 } } as const;
    expect(new LineReader().line("## Title", [{ start: 0, length: 8, style: red }]).lines).toEqual([
      { kind: "heading", level: 2, text: "Title", spans: [{ start: 0, length: 5, style: red }] },
    ]);
  });
  it("marks the first line of each code block", () => {
    const reader = new LineReader();
    const lines = ["```", "a", "b", "```", "```", "c", "```"].flatMap((text) => reader.line(text).lines);
    expect(lines.map((line) => line.kind === "code" && line.first === true)).toEqual([true, false, true]);
  });
  it("shows a ninth level of quote as a paragraph", () => {
    expect(new LineReader().line("> ".repeat(9) + "deep").lines[0]).toMatchObject({ kind: "paragraph" });
  });
  it("shows a line of 8,193 characters as a paragraph", () => {
    const text = "# " + "x".repeat(8191);
    expect(new LineReader().line(text).lines).toEqual([{ kind: "paragraph", text }]);
  });
  it("shows a ninth level of list as a paragraph and keeps the eight above it", () => {
    const reader = new LineReader();
    const lines = Array.from({ length: 9 }, (_, level) => "  ".repeat(level) + "- x").flatMap((text) => reader.line(text).lines);
    expect(lines.map((line) => (line.kind === "item" ? line.list : line.kind))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, "paragraph"]);
    expect(lines[8]).toEqual({ kind: "paragraph", text: "- x" });
    expect(reader.line("  ".repeat(7) + "- y").lines[0]).toMatchObject({ kind: "item", list: 8 });
  });
  it("puts a range over `- **a**` on the item's `a`", () => {
    const red = { fg: { kind: "palette", index: 1 } } as const;
    expect(new LineReader().line("- **a**", [{ start: 4, length: 1, style: red }]).lines).toEqual([
      { kind: "item", list: 1, marker: "bullet", text: "a", spans: [{ start: 0, length: 1, bold: true, style: red }] },
    ]);
  });
  it("ends a list and a quote at a line beyond a limit", () => {
    for (const over of ["x".repeat(8193), "> ".repeat(9) + "deep"]) {
      for (const [item, text, shown] of [["- a", "  b", {}], ["> - a", ">   b", { quote: 1 }]] as const) {
        const reader = new LineReader();
        reader.line(item);
        expect(reader.line(over).lines[0]).toMatchObject({ kind: "paragraph" });
        expect(reader.line(text).lines).toEqual([{ kind: "paragraph", ...shown, text: "b" }]);
      }
    }
  });
  it("reads a line of 8,193 spaces and tabs as a blank line", () => {
    expect(new LineReader().line(" \t".repeat(4097)).lines).toEqual([{ kind: "blank" }]);
  });
  it("keeps a colour inside a code block", () => {             // color-in-fence, by hand: take the expected spans from the vector
    const blue = { fg: { kind: "palette", index: 4 } } as const;
    const reader = new LineReader();
    const lines = [
      ...reader.line("```").lines,
      ...reader.line("~~~", [{ start: 0, length: 3, style: blue }]).lines,
      ...reader.line("water").lines,
      ...reader.line("```").lines,
    ];
    expect(lines).toEqual([
      { kind: "code", text: "~~~", spans: [{ start: 0, length: 3, style: blue }], first: true },
      { kind: "code", text: "water" },
    ]);
  });
});
