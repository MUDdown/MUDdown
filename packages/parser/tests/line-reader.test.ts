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
  it("continues a quoted item after a blank line only inside the quote", () => {
    for (const [text, shown] of [[">   b", { kind: "continuation", list: 1, quote: 1, text: "b" }], ["  b", { kind: "paragraph", text: "b" }]] as const) {
      const reader = new LineReader();
      reader.line("> - a");
      reader.line("");
      expect(reader.line(text).lines).toEqual([shown]);
    }
  });
  it("shows a possible header at once and replaces it when the delimiter row arrives", () => {
    const reader = new LineReader();
    expect(reader.line("| a | b |")).toEqual({ lines: [{ kind: "paragraph", text: "| a | b |" }] });
    expect(reader.line("|---|--:|")).toEqual({ lines: [{ kind: "tableHeader", align: ["none", "right"], cells: [{ text: "a" }, { text: "b" }] }], replacesLast: true });
    expect(reader.line("| 1 | 2 |").lines).toEqual([{ kind: "tableRow", cells: [{ text: "1" }, { text: "2" }] }]);
  });
  it("ends a table at a prompt", () => {                       // table-ends-at-prompt
    const reader = new LineReader();
    for (const text of ["| a |", "|---|", "| 1 |"]) reader.line(text);
    reader.prompt();
    expect(reader.line("| 2 |").lines).toEqual([{ kind: "paragraph", text: "| 2 |" }]);
  });
  it("leaves a waiting header a paragraph after a prompt", () => {   // table-header-pending-at-prompt
    const reader = new LineReader();
    reader.line("| a |");
    reader.prompt();
    expect(reader.line("|---|")).toEqual({ lines: [{ kind: "paragraph", text: "|---|" }] });
  });
  it("shows a table of 65 columns as paragraphs", () => {
    const reader = new LineReader();
    const row = "|" + " x |".repeat(65);
    reader.line(row);
    const result = reader.line("|" + "---|".repeat(65));
    expect(result.replacesLast).toBeUndefined();
    expect(result.lines[0]).toMatchObject({ kind: "paragraph" });
  });
  it("treats a header cell that held only a colour change as empty", () => {   // table-empty-header-color, by hand
    const red = { fg: { kind: "palette", index: 1 } } as const;
    const reader = new LineReader();
    reader.line("|  | |", [{ start: 1, length: 2, style: red }]);
    expect(reader.line("|:--|--:|")).toEqual({ lines: [{ kind: "tableHeader", align: ["left", "right"], cells: [{ text: "" }, { text: "" }] }], replacesLast: true });
    expect(reader.line("| Strength | 18 |").lines).toEqual([{ kind: "tableRow", cells: [{ text: "Strength" }, { text: "18" }] }]);
  });
  it("puts each range on its own cell, past an escaped pipe", () => {
    const red = { fg: { kind: "palette", index: 1 } } as const;
    const reader = new LineReader();
    reader.line("| a | b |");
    reader.line("|---|---|");
    // "| x \| y | z |": the range covers "y" in the first cell and "z" in the second.
    expect(reader.line("| x \\| y | z |", [{ start: 7, length: 1, style: red }, { start: 11, length: 1, style: red }]).lines).toEqual([
      { kind: "tableRow", cells: [{ text: "x | y", spans: [{ start: 4, length: 1, style: red }] }, { text: "z", spans: [{ start: 0, length: 1, style: red }] }] },
    ]);
  });
  it("ends a list when a table starts under it", () => {
    const reader = new LineReader();
    reader.line("- a");
    expect(reader.line("  | x |").lines).toEqual([{ kind: "continuation", list: 1, text: "| x |" }]);
    expect(reader.line("  |---|")).toEqual({ lines: [{ kind: "tableHeader", align: ["none"], cells: [{ text: "x" }] }], replacesLast: true });
    reader.line("");
    expect(reader.line("  b").lines).toEqual([{ kind: "paragraph", text: "b" }]);
  });
});
