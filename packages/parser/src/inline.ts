import type { MarkdownSpan, StyleRange, TextStyle } from "@muddown/shared";

// Inline markup of Markdown Text for MUDs: escapes, code spans, emphasis and strikethrough,
// read within one line. Every content character keeps the offset it had in the input, so
// style ranges over the input land on the right content characters.

const BOLD = 1;
const ITALIC = 2;
const STRIKE = 4;
const CODE = 8;

/** One UTF-16 unit of content text, its offset in the input, and the Markdown flags on it. */
interface Unit { ch: string; at: number; flags: number }

/** A run of `*`, `_` or `~~` that may open or close emphasis. */
interface Delimiter {
  char: "*" | "_" | "~";
  /** Index of the segment holding the run's units. Segments are only appended, so this also orders delimiters. */
  segment: number;
  /** Units of the run not yet used as markers. */
  count: number;
  /** Length of the run as it was read. */
  length: number;
  canOpen: boolean;
  canClose: boolean;
}

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const UNICODE_WHITESPACE = /^[\t\n\f\r\p{Zs}]$/u;
const UNICODE_PUNCTUATION = /^[\p{P}\p{S}]$/u;

function runLength(text: string, from: number, ch: string): number {
  let end = from;
  while (text[end] === ch) end++;
  return end - from;
}

/** The character (code point) that ends just before `index`, or "" at the start of the line. */
function charBefore(text: string, index: number): string {
  if (index === 0) return "";
  const low = text.charCodeAt(index - 1);
  if (index >= 2 && low >= 0xdc00 && low <= 0xdfff) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text[index - 1];
}

/** The character (code point) that starts at `index`, or "" at the end of the line. */
function charAfter(text: string, index: number): string {
  const point = text.codePointAt(index);
  return point === undefined ? "" : String.fromCodePoint(point);
}

const isWhitespace = (ch: string): boolean => ch === "" || UNICODE_WHITESPACE.test(ch);
const isPunctuation = (ch: string): boolean => ch !== "" && UNICODE_PUNCTUATION.test(ch);

/** Start of the next run of exactly `n` backticks at or after `from`, or -1. */
function findBackticks(text: string, from: number, n: number): number {
  let index = from;
  while (index < text.length) {
    if (text[index] !== "`") {
      index++;
      continue;
    }
    const run = runLength(text, index, "`");
    if (run === n) return index;
    index += run;
  }
  return -1;
}

/**
 * Match delimiters into emphasis by CommonMark's "process emphasis" procedure, with GFM's
 * two-tilde strikethrough, applying flags to the units between each matched pair.
 */
function processEmphasis(segments: Unit[][], stack: Delimiter[]): void {
  // Keyed by the closer's character, whether it can open, and its length mod 3: the segment
  // below which no opener for such a closer can be found.
  const openersBottom = new Map<string, number>();
  let current = 0;
  while (current < stack.length) {
    const closer = stack[current];
    if (!closer.canClose) {
      current++;
      continue;
    }
    const key = `${closer.char}${closer.canOpen ? "o" : ""}${closer.length % 3}`;
    const floor = openersBottom.get(key) ?? -1;
    let found = -1;
    for (let index = current - 1; index >= 0 && stack[index].segment > floor; index--) {
      const opener = stack[index];
      if (opener.char !== closer.char || !opener.canOpen) continue;
      if (
        closer.char !== "~" &&
        (opener.canClose || closer.canOpen) &&
        (opener.length + closer.length) % 3 === 0 &&
        !(opener.length % 3 === 0 && closer.length % 3 === 0)
      ) continue;
      found = index;
      break;
    }

    if (found < 0) {
      openersBottom.set(key, closer.segment - 1);
      if (closer.canOpen) current++;
      else stack.splice(current, 1);
      continue;
    }

    const opener = stack[found];
    const used = closer.char === "~" || (opener.count >= 2 && closer.count >= 2) ? 2 : 1;
    const flag = closer.char === "~" ? STRIKE : used === 2 ? BOLD : ITALIC;
    opener.count -= used;
    closer.count -= used;
    segments[opener.segment].splice(opener.count, used);
    segments[closer.segment].splice(0, used);
    for (let segment = opener.segment + 1; segment < closer.segment; segment++) {
      for (const unit of segments[segment]) unit.flags |= flag;
    }
    // Delimiters between the pair can no longer match; they stay as typed.
    stack.splice(found + 1, current - found - 1);
    current = found + 1;
    if (opener.count === 0) {
      stack.splice(found, 1);
      current--;
    }
    if (closer.count === 0) stack.splice(current, 1);
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const left: [string, unknown][] = Object.entries(a);
  const right = new Map<string, unknown>(Object.entries(b));
  return left.length === right.size && left.every(([key, value]) => right.has(key) && sameValue(value, right.get(key)));
}

/**
 * Read a line's inline markup. `text` out is the content text; each span covers a stretch of it
 * with the same Markdown flags and the same style from `ranges`, which are over `text` in.
 */
export function parseInline(text: string, ranges?: StyleRange[]): { text: string; spans: MarkdownSpan[] } {
  const segments: Unit[][] = [[]];
  const stack: Delimiter[] = [];
  const push = (ch: string, at: number, flags = 0): void => {
    segments[segments.length - 1].push({ ch, at, flags });
  };
  const pushTyped = (from: number, count: number): void => {
    for (let k = 0; k < count; k++) push(text[from + k], from + k);
  };

  let index = 0;
  while (index < text.length) {
    const ch = text[index];

    if (ch === "\\" && index + 1 < text.length && ASCII_PUNCTUATION.test(text[index + 1])) {
      push(text[index + 1], index + 1);
      index += 2;
      continue;
    }

    if (ch === "`") {
      const n = runLength(text, index, "`");
      const close = findBackticks(text, index + n, n);
      if (close < 0) {
        pushTyped(index, n);
        index += n;
        continue;
      }
      let from = index + n;
      let to = close;
      if (text[from] === " " && text[to - 1] === " " && /[^ ]/.test(text.slice(from, to))) {
        from++;
        to--;
      }
      for (let k = from; k < to; k++) push(text[k], k, CODE);
      index = close + n;
      continue;
    }

    if (ch === "*" || ch === "_" || ch === "~") {
      const n = runLength(text, index, ch);
      if (ch === "~" && n !== 2) {
        pushTyped(index, n);
        index += n;
        continue;
      }
      const before = charBefore(text, index);
      const after = charAfter(text, index + n);
      const leftFlanking = !isWhitespace(after) && (!isPunctuation(after) || isWhitespace(before) || isPunctuation(before));
      const rightFlanking = !isWhitespace(before) && (!isPunctuation(before) || isWhitespace(after) || isPunctuation(after));
      const canOpen = ch === "_" ? leftFlanking && (!rightFlanking || isPunctuation(before)) : leftFlanking;
      const canClose = ch === "_" ? rightFlanking && (!leftFlanking || isPunctuation(after)) : rightFlanking;
      segments.push([]);
      pushTyped(index, n);
      stack.push({ char: ch, segment: segments.length - 1, count: n, length: n, canOpen, canClose });
      segments.push([]);
      index += n;
      continue;
    }

    push(ch, index);
    index++;
  }

  processEmphasis(segments, stack);

  const styles: (TextStyle | undefined)[] = [];
  for (const range of ranges ?? []) {
    const end = Math.min(text.length, range.start + range.length);
    for (let k = Math.max(0, range.start); k < end; k++) styles[k] = range.style;
  }

  let content = "";
  const spans: MarkdownSpan[] = [];
  let open: { span: MarkdownSpan; flags: number; style: TextStyle | undefined } | undefined;
  for (const unit of segments.flat()) {
    const offset = content.length;
    content += unit.ch;
    const style = styles[unit.at];
    if (unit.flags === 0 && style === undefined) {
      open = undefined;
      continue;
    }
    if (open && open.flags === unit.flags && sameValue(open.style, style)) {
      open.span.length++;
      continue;
    }
    const span: MarkdownSpan = { start: offset, length: 1 };
    if (unit.flags & BOLD) span.bold = true;
    if (unit.flags & ITALIC) span.italic = true;
    if (unit.flags & STRIKE) span.strike = true;
    if (unit.flags & CODE) span.code = true;
    if (style) span.style = style;
    spans.push(span);
    open = { span, flags: unit.flags, style };
  }
  return { text: content, spans };
}
