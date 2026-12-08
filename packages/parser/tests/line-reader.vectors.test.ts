import { describe, it, expect } from "vitest";
import type { MarkdownLine } from "@muddown/shared";
import { LineReader } from "../src/index.js";
import { loadVectors, readerLines, toVectorLine } from "./vectors.js";

const READY = ["emphasis", "literal", "links", "lines", "headings", "rules", "quotes", "code", "switching"];   // each task in this layer adds its groups
const DEFERRED = ["quote-list", "quote-nested-list", "code-fence-after-list", "lines-tab-indent", "lines-tab-after-marker"];   // ids that wait for a later task; empty by Task 6

describe.each(loadVectors().filter((v) => READY.includes(v.group) && !DEFERRED.includes(v.id) && readerLines(v) !== null))("$group / $id", (vector) => {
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
