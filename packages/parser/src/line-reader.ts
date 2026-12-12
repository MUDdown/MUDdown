import type { ColumnAlign, MarkdownCell, MarkdownLine, MarkdownSpan, StyleRange } from "@muddown/shared";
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

/** An open list item. */
interface OpenItem {
  /** Column the item's text starts at, one space after its marker. */
  column: number;
}

/** A cell of a table row: where its text starts and ends, spaces around it dropped. */
interface CellBounds {
  start: number;
  end: number;
}

/** A row waiting for its delimiter row, or the table its delimiter row started. */
type TableState =
  | { state: "header"; text: string; ranges: StyleRange[] | undefined; cells: CellBounds[] }
  | { state: "rows"; columns: number };

type Summary = Extract<MarkdownLine, { kind: "summary" }>;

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

/** The cells of the row `text.slice(at, end)`, which starts with `|`. A `\` escapes the character after it. */
function rowCells(text: string, at: number, end: number): CellBounds[] {
  const cells: CellBounds[] = [];
  const push = (start: number, stop: number): void => {
    while (start < stop && isSpace(text[start])) start++;
    while (stop > start && isSpace(text[stop - 1])) stop--;
    cells.push({ start, end: stop });
  };
  let start = at + 1;
  for (let i = start; i < end; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "|") {
      push(start, i);
      start = i + 1;
    }
  }
  // A `|` at the end of the row is optional.
  if (cells.length === 0 || /[^ \t]/.test(text.slice(start, end))) push(start, end);
  return cells;
}

/** The alignment of each cell of a delimiter row, or null if the row is not one. */
function delimiterRow(text: string, cells: CellBounds[]): ColumnAlign[] | null {
  const align: ColumnAlign[] = [];
  for (const { start, end } of cells) {
    const cell = /^(:?)-+(:?)$/.exec(text.slice(start, end));
    if (!cell) return null;
    align.push(cell[1] && cell[2] ? "center" : cell[1] ? "left" : cell[2] ? "right" : "none");
  }
  return align;
}

/** A table cell: `text.slice(start, end)` with each `\|` made a `|`, and its inline markup read. */
function tableCell(text: string, ranges: StyleRange[] | undefined, { start, end }: CellBounds): MarkdownCell {
  let content = "";
  /** For each position of `text` from `start` to `end`, the index in `content` of the first unit at or after it. */
  const to: number[] = [];
  for (let i = start; i < end; i++) {
    to.push(content.length);
    if (text[i] === "\\" && text[i + 1] === "|" && i + 1 < end) {
      i++;
      to.push(content.length);
    }
    content += text[i];
  }
  to.push(content.length);
  const unitAt = (position: number): number => to[Math.min(Math.max(position, start), end) - start];
  // Each range moves with the units it covers; a range over only a dropped `\` is lost with it.
  const moved: StyleRange[] = [];
  for (const range of ranges ?? []) {
    const first = unitAt(range.start);
    const stop = unitAt(range.start + range.length);
    if (stop > first) moved.push({ start: first, length: stop - first, style: range.style });
  }
  return inline(content, moved, 0, content.length);
}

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
  /** Quote depth of the last line read that was not blank or code. */
  private quote = 0;
  /** The open list items, outermost first. */
  private list: OpenItem[] = [];
  /** The open table, or the row waiting for its delimiter row. Only a row of a table keeps it. */
  private table: TableState | null = null;
  /** Sections open, those beyond the limit too, so that each closing line closes the section its opening line opened. */
  private sections = 0;
  /** The summary the last line returned, until a summary line fills it in. Only the line straight after it can. */
  private summary: Summary | null = null;

  /** Whether a code block is open: the next line is read as code or closes it. */
  get inCode(): boolean {
    return this.fence !== null;
  }

  /** Read one Markdown line (no line end, escape sequences already removed). */
  line(text: string, ranges?: StyleRange[]): ReadResult {
    const result = this.read(text, ranges);
    // Every line in a section carries its depth; a summary carries the depth of the section it opens.
    const section = Math.min(this.sections, MAX_SECTION_DEPTH);
    if (section > 0) for (const line of result.lines) line.section = section;
    return result;
  }

  private read(text: string, ranges: StyleRange[] | undefined): ReadResult {
    const table = this.table;
    this.table = null;
    const summary = this.summary;
    this.summary = null;
    const blank = !/[^ \t]/.test(text);
    if (text.length > MAX_LINE_LENGTH && !blank) return { lines: [this.asTyped(text, ranges)] };

    // Rule 1: inside an open code block, the line closes the block or is a line of code.
    if (this.fence) return { lines: this.codeLine(this.fence, text, ranges) };

    // Rule 2: a line of nothing but spaces and tabs is a blank line. A blank line closes nothing.
    if (blank) return { lines: [{ kind: "blank" }] };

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
    const depth = quote > 0 ? { quote } : {};
    if (at >= end) return { lines: [{ kind: "blank", ...depth }] };
    // A list inside a quote and a list outside it are never one list.
    if (quote !== this.quote) this.list = [];
    this.quote = quote;
    const content = text.slice(at, end);

    // Rule 5: whole lines open and close a section, and the line straight after an opening line may give its summary.
    if (quote === 0) {
      const open = content === "<details>" || content === "<details open>";
      if (open || (content === "</details>" && this.sections > 0)) {
        this.list = [];
        this.sections += open ? 1 : -1;
        // A section beyond the limit is counted but not opened: its opening and closing lines are shown as paragraphs.
        if (this.sections >= (open ? MAX_SECTION_DEPTH + 1 : MAX_SECTION_DEPTH)) return { lines: [{ kind: "paragraph", ...typed(text, ranges, at, end) }] };
        if (!open) return { lines: [] };
        this.summary = { kind: "summary", section: this.sections, text: "", ...(content === "<details open>" ? { open: true as const } : {}) };
        return { lines: [{ ...this.summary }] };
      }
      if (summary && content.length >= 19 && content.startsWith("<summary>") && content.endsWith("</summary>")) {
        let from = at + 9;
        while (from < end - 10 && isSpace(text[from])) from++;
        let to = end - 10;
        while (to > from && isSpace(text[to - 1])) to--;
        return { lines: [{ ...summary, ...inline(text, ranges, from, to) }], replacesLast: true };
      }
    }

    // Rule 6: three or more backticks or tildes open a code block, outside a quote.
    const fence = quote === 0 ? /^(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/.exec(content) : null;
    if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
      this.fence = { char: fence[1][0] === "`" ? "`" : "~", length: fence[1].length, indent, first: true };
      if (fence[2] !== "") this.fence.language = fence[2];
      this.list = [];
      return { lines: [] };
    }

    // Rule 7: a line that starts with `|` is a row of a table, outside a quote.
    if (quote === 0 && content[0] === "|") {
      const cells = rowCells(text, at, end);
      if (table?.state === "rows") {
        this.table = table;
        const row = Array.from({ length: table.columns }, (_, i) => (i < cells.length ? tableCell(text, ranges, cells[i]) : { text: "" }));
        return { lines: [{ kind: "tableRow", cells: row }] };
      }
      if (table?.state === "header" && cells.length === table.cells.length) {
        const align = delimiterRow(text, cells);
        if (align) {
          this.table = { state: "rows", columns: align.length };
          this.list = [];
          const header = table.cells.map((cell) => tableCell(table.text, table.ranges, cell));
          return { lines: [{ kind: "tableHeader", align, cells: header }], replacesLast: true };
        }
      }
      // Any other row is tried as a header. Until its delimiter row arrives, the rules below show it.
      if (cells.length <= MAX_TABLE_COLUMNS) this.table = { state: "header", text, ranges, cells };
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
      this.list = [];
      return { lines: [{ kind: "heading", level: HEADING_LEVELS[heading[1].length - 1], ...depth, ...inline(text, ranges, from, to) }] };
    }

    // Rule 9: three or more of one of `-`, `*` and `_`, with only spaces between, make a rule.
    if (/^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(content)) {
      this.list = [];
      return { lines: [{ kind: "rule", ...depth }] };
    }

    // Rules 10 and 11: close every open item whose text starts beyond this line's indentation.
    while (this.list.length > 0 && this.list[this.list.length - 1].column > indent) this.list.pop();

    // Rule 10: a list marker, a space and some text make an item, nested in the deepest item still open.
    const item = /^(?:[-*+]|(\d{1,9})[.)])[ \t]+(?=[^ \t])/.exec(content);
    if (item) {
      if (this.list.length === MAX_LIST_DEPTH) return { lines: [{ kind: "paragraph", ...depth, ...typed(text, ranges, at, end) }] };
      const marker = item[1] === undefined ? { marker: "bullet" as const } : { marker: "ordered" as const, number: Number(item[1]) };
      // The text starts one space after the marker; further spaces are dropped, and a task's box is part of the text.
      this.list.push({ column: indent + item[0].trimEnd().length + 1 });
      let from = at + item[0].length;
      const box = /^\[([ xX])\][ \t]+(?=[^ \t])/.exec(text.slice(from, end));
      const task = box ? { task: box[1] === " " ? ("open" as const) : ("done" as const) } : {};
      if (box) from += box[0].length;
      return { lines: [{ kind: "item", list: this.list.length, ...marker, ...task, ...depth, ...inline(text, ranges, from, end) }] };
    }

    // Rule 11: a line of text continues the deepest item still open.
    if (this.list.length > 0) return { lines: [{ kind: "continuation", list: this.list.length, ...depth, ...inline(text, ranges, at, end) }] };

    // Rule 12: any other line is a paragraph.
    return { lines: [{ kind: "paragraph", ...depth, ...inline(text, ranges, at, end) }] };
  }

  /** A prompt was shown. It ends a table; a row waiting for its delimiter row stays the paragraph it was shown as. */
  prompt(): void {
    this.table = null;
  }

  /** The message ended. Everything open ends with it: a code block, a list, a table and every section. */
  end(): void {
    this.fence = null;
    this.quote = 0;
    this.list = [];
    this.table = null;
    this.sections = 0;
    this.summary = null;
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

  /** A line beyond a limit: a paragraph outside any quote, holding the line as typed. It ends any open list. */
  private asTyped(text: string, ranges: StyleRange[] | undefined): MarkdownLine {
    this.quote = 0;
    this.list = [];
    let start = 0;
    while (isSpace(text[start])) start++;
    let end = text.length;
    while (end > start && text[end - 1] === " ") end--;
    return { kind: "paragraph", ...typed(text, ranges, start, end) };
  }
}
