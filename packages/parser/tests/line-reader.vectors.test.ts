import { describe, it, expect } from "vitest";
import type { MarkdownLine } from "@muddown/shared";
import { LineReader } from "../src/index.js";
import { loadVectors, readerLines, toVectorLine } from "./vectors.js";

describe.each(loadVectors().filter((v) => readerLines(v) !== null))("$group / $id", (vector) => {
  it(vector.rule, () => {
    const reader = new LineReader();
    const shown: MarkdownLine[] = [];
    for (const text of readerLines(vector) ?? []) {
      const result = reader.line(text);
      if (result.replacesLast) shown.pop();
      shown.push(...result.lines);
    }
    reader.end();
    expect(shown.map((line) => toVectorLine(line, 0))).toEqual(vector.lines);
  });
});

it("finds the vectors a reader can run alone", () => {
  expect(loadVectors()).toHaveLength(237);
  expect(loadVectors().filter((v) => readerLines(v) !== null)).toHaveLength(164);
});
