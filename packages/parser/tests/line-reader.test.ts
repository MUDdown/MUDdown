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
