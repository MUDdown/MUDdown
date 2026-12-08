import type { MarkdownLine, StyleRange } from "@muddown/shared";
import { parseInline } from "./inline.js";

export const MAX_QUOTE_DEPTH = 8, MAX_LIST_DEPTH = 8, MAX_SECTION_DEPTH = 4, MAX_TABLE_COLUMNS = 64, MAX_LINE_LENGTH = 8192;

export interface ReadResult {
  lines: MarkdownLine[];
  /** The first of `lines` takes the place of the line this reader returned last. */
  replacesLast?: true;
}

/** The ranges that fall within `text.slice(start, end)`, cut to it and counted from `start`. */
function sliceRanges(ranges: StyleRange[] | undefined, start: number, end: number): StyleRange[] {
  const sliced: StyleRange[] = [];
  for (const range of ranges ?? []) {
    const from = Math.max(start, range.start);
    const to = Math.min(end, range.start + range.length);
    if (to > from) sliced.push({ start: from - start, length: to - from, style: range.style });
  }
  return sliced;
}

/** Reads Markdown lines one at a time, by the line rules of Markdown Text for MUDs. */
export class LineReader {
  /** Read one Markdown line (no line end, escape sequences already removed). */
  line(text: string, ranges?: StyleRange[]): ReadResult {
    // Rule 2: a line of nothing but spaces and tabs is a blank line.
    const start = text.search(/[^ \t]/);
    if (start < 0) return { lines: [{ kind: "blank" }] };

    // Rule 3: leading spaces (and tabs) are dropped, and trailing spaces.
    let end = text.length;
    while (text[end - 1] === " ") end--;

    // Rule 12: any other line is a paragraph.
    const { text: content, spans } = parseInline(text.slice(start, end), sliceRanges(ranges, start, end));
    return { lines: [spans.length > 0 ? { kind: "paragraph", text: content, spans } : { kind: "paragraph", text: content }] };
  }

  /** A prompt was shown. */
  prompt(): void {}

  /** The message ended. */
  end(): void {}
}
