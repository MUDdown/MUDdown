import type { MarkdownLine, MarkdownSpan, StyleRange } from "@muddown/shared";
import { parseInline } from "./inline.js";

export const MAX_QUOTE_DEPTH = 8, MAX_LIST_DEPTH = 8, MAX_SECTION_DEPTH = 4, MAX_TABLE_COLUMNS = 64, MAX_LINE_LENGTH = 8192;

export interface ReadResult {
  lines: MarkdownLine[];
  /** The first of `lines` takes the place of the line this reader returned last. */
  replacesLast?: true;
}

/** The code block a fence line opened. */
interface Fence {
  char: "`" | "~";
  /** Length of the opening run; a closing run must be at least as long. */
  length: number;
  /** Columns the opening line was indented; up to this many are dropped from each line of code. */
  indent: number;
  language?: string;
  /** True until the block's first line of code has been read. */
  first: boolean;
}

const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;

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

const isSpace = (ch: string | undefined): boolean => ch === " " || ch === "\t";

/** Text and spans of `text.slice(start, end)`, with its inline markup read. */
function inline(text: string, ranges: StyleRange[] | undefined, start: number, end: number): { text: string; spans?: MarkdownSpan[] } {
  const read = parseInline(text.slice(start, end), sliceRanges(ranges, start, end));
  return read.spans.length > 0 ? read : { text: read.text };
}

/** Text and spans of `text.slice(start, end)` as typed: the style ranges, and no Markdown read. */
function typed(text: string, ranges: StyleRange[] | undefined, start: number, end: number): { text: string; spans?: StyleRange[] } {
  const spans = sliceRanges(ranges, start, end);
  return spans.length > 0 ? { text: text.slice(start, end), spans } : { text: text.slice(start, end) };
}

/** Reads Markdown lines one at a time, by the line rules of Markdown Text for MUDs. */
export class LineReader {
  // Block state carried from one line to the next.
  /** The open code block, if any. */
  private fence: Fence | null = null;
  /** Quote depth of the last line read outside a code block. */
  private quote = 0;

  /** Read one Markdown line (no line end, escape sequences already removed). */
  line(text: string, ranges?: StyleRange[]): ReadResult {
    if (text.length > MAX_LINE_LENGTH) return { lines: [this.asTyped(text, ranges)] };

    // Rule 1: inside an open code block, the line closes the block or is a line of code.
    if (this.fence) return { lines: this.codeLine(this.fence, text, ranges) };

    // Rule 2: a line of nothing but spaces and tabs is a blank line.
    if (!/[^ \t]/.test(text)) {
      this.quote = 0;
      return { lines: [{ kind: "blank" }] };
    }

    // Rule 3: leading spaces are counted and dropped, a tab as four, and trailing spaces are dropped.
    let end = text.length;
    while (text[end - 1] === " ") end--;
    let at = 0;
    let indent = 0;
    const skipSpaces = (): void => {
      indent = 0;
      for (; isSpace(text[at]); at++) indent += text[at] === "\t" ? 4 : 1;
    };
    skipSpaces();

    // Rule 4: each `>` adds a level of quote, with one space after it its own; the rest is read again.
    let quote = 0;
    while (text[at] === ">") {
      quote++;
      at++;
      if (isSpace(text[at])) at++;
      skipSpaces();
    }
    if (quote > MAX_QUOTE_DEPTH) return { lines: [this.asTyped(text, ranges)] };
    this.quote = quote;
    const depth = quote > 0 ? { quote } : {};
    if (at >= end) return { lines: [{ kind: "blank", ...depth }] };
    const content = text.slice(at, end);

    // Rule 6: three or more backticks or tildes open a code block, outside a quote.
    const fence = quote === 0 ? /^(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/.exec(content) : null;
    if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
      this.fence = { char: fence[1][0] === "`" ? "`" : "~", length: fence[1].length, indent, first: true };
      if (fence[2] !== "") this.fence.language = fence[2];
      return { lines: [] };
    }

    // Rule 8: one to six `#`, then a space or the end of the line, make a heading.
    const heading = /^(#{1,6})(?:[ \t]|$)/.exec(content);
    if (heading) {
      let from = at + heading[1].length;
      while (from < end && isSpace(text[from])) from++;
      let to = end;
      while (to > from && isSpace(text[to - 1])) to--;
      // A closing run of `#` with a space before it, or that is all the text, is dropped.
      let run = to;
      while (run > from && text[run - 1] === "#") run--;
      if (run < to && (run === from || isSpace(text[run - 1]))) {
        to = run;
        while (to > from && isSpace(text[to - 1])) to--;
      }
      return { lines: [{ kind: "heading", level: HEADING_LEVELS[heading[1].length - 1], ...depth, ...inline(text, ranges, from, to) }] };
    }

    // Rule 9: three or more of one of `-`, `*` and `_`, with only spaces between, make a rule.
    if (/^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(content)) return { lines: [{ kind: "rule", ...depth }] };

    // Rule 12: any other line is a paragraph.
    return { lines: [{ kind: "paragraph", ...depth, ...inline(text, ranges, at, end) }] };
  }

  /** A prompt was shown. */
  prompt(): void {}

  /** The message ended. A code block left open ends with it. */
  end(): void {
    this.fence = null;
    this.quote = 0;
  }

  /** Rule 1: close the open code block, or read a line of code. */
  private codeLine(fence: Fence, text: string, ranges: StyleRange[] | undefined): MarkdownLine[] {
    const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(text);
    if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
      this.fence = null;
      return [];
    }
    // Up to the opening line's indentation is dropped; the rest is shown as sent.
    let at = 0;
    for (let columns = 0; isSpace(text[at]); at++) {
      columns += text[at] === "\t" ? 4 : 1;
      if (columns > fence.indent) break;
    }
    const line: MarkdownLine = {
      kind: "code",
      ...typed(text, ranges, at, text.length),
      ...(fence.language !== undefined ? { language: fence.language } : {}),
      ...(fence.first ? { first: true } : {}),
    };
    fence.first = false;
    return [line];
  }

  /** A line beyond a limit: a paragraph holding the line as typed. */
  private asTyped(text: string, ranges: StyleRange[] | undefined): MarkdownLine {
    let start = 0;
    while (isSpace(text[start])) start++;
    let end = text.length;
    while (end > start && text[end - 1] === " ") end--;
    return { kind: "paragraph", ...typed(text, ranges, start, end) };
  }
}
