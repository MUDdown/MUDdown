import type { MarkdownLink, MarkdownSpan, StyleRange, TextStyle } from "@muddown/shared";

// Inline markup of Markdown Text for MUDs: escapes, code spans, emphasis and strikethrough,
// links and images, read within one line. Every content character keeps the offset it had in
// the input, so style ranges over the input land on the right content characters.

const BOLD = 1;
const ITALIC = 2;
const STRIKE = 4;
const CODE = 8;

/** One UTF-16 unit of content text, its offset in the input, and the Markdown flags and link on it. */
interface Unit { ch: string; at: number; flags: number; link?: MarkdownLink }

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

/** A `[` or `![` that may open a link's text. */
interface Bracket {
  /** Index of the segment holding the bracket's units. */
  segment: number;
  /** Length of the delimiter stack when the bracket was read; emphasis in the link's text is matched above it. */
  bottom: number;
  /** Input offset of the link's text. */
  textAt: number;
  /** False once a link is made inside it: a link's text cannot hold another link. */
  active: boolean;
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
 * For each `(` of `text`, where a destination not between `<` and `>` that starts after it stops: at the
 * `)` that closes the `(`, or at the space, tab or line end where the `(` is the innermost one open.
 * -1 where a `(` opened after it is still open there, so the destination fails. Spaces straight after
 * the `(` come before the destination and do not stop it. Escapes are skipped as `readDestination` skips them.
 * Computing every stop in one pass keeps a line of many failed destinations from being scanned again for each.
 */
function destinationStops(text: string): Int32Array {
  const stops = new Int32Array(text.length).fill(-1);
  const open: number[] = [];
  for (let index = 0; index <= text.length; index++) {
    const ch = text[index];
    if (index === text.length || ch === " " || ch === "\t") {
      const innermost = open.pop();
      if (innermost !== undefined) stops[innermost] = index;
      open.length = 0;
    } else if (ch === "\\" && ASCII_PUNCTUATION.test(text[index + 1] ?? "")) {
      index++;
    } else if (ch === "(") {
      if (text[index + 1] === " " || text[index + 1] === "\t") {
        // The destination of a `(` before it would stop at these spaces with this `(` open: it fails.
        open.length = 0;
        open.push(index);
        while (text[index + 1] === " " || text[index + 1] === "\t") index++;
      } else open.push(index);
    } else if (ch === ")") {
      const opener = open.pop();
      if (opener !== undefined) stops[opener] = index;
    }
  }
  return stops;
}

/**
 * Read the `(destination "title")` of an inline link, `from` at its `(`. A destination ends at a
 * space or an unbalanced `)`, or runs between `<` and `>`; backslash escapes are removed from it and
 * from the title. Anything else, a title in parentheses among it, gives null: the link is shown as typed.
 * `stops` gives `destinationStops(text)`.
 */
function readDestination(text: string, from: number, stops: () => Int32Array): { link: MarkdownLink; end: number } | null {
  if (text[from] !== "(") return null;
  let index = from + 1;
  const skipSpace = (): void => {
    while (text[index] === " " || text[index] === "\t") index++;
  };
  /** Read the character at `index` into `into`, a backslash escape as its character. */
  const take = (into: string): string => {
    if (text[index] === "\\" && ASCII_PUNCTUATION.test(text[index + 1] ?? "")) {
      index += 2;
      return into + text[index - 1];
    }
    index++;
    return into + text[index - 1];
  };
  skipSpace();

  let destination = "";
  if (text[index] === "<") {
    index++;
    while (text[index] !== ">") {
      if (index >= text.length || text[index] === "<") return null;
      destination = take(destination);
    }
    index++;
  } else {
    const stop = stops()[from];
    if (stop < 0) return null;
    while (index < stop) destination = take(destination);
  }

  const afterDestination = index;
  skipSpace();
  const quote = text[index];
  if (index === afterDestination || (quote !== '"' && quote !== "'")) {
    return text[index] === ")" ? { link: { destination }, end: index + 1 } : null;
  }
  let title = "";
  index++;
  while (text[index] !== quote) {
    if (index >= text.length) return null;
    title = take(title);
  }
  index++;
  skipSpace();
  return text[index] === ")" ? { link: { destination, title }, end: index + 1 } : null;
}

/** `address` starts with one of `schemes` and has more after it. */
function hasScheme(address: string, schemes: readonly string[]): boolean {
  return schemes.some((scheme) => address.length > scheme.length && address.startsWith(scheme));
}

/**
 * End of a bare web address starting at `from`: it runs to the next space or `<`, or `[` or `]`
 * when `inBracket`, then loses its last character while that is one of `.,:;!?*_~`, or a `)`
 * with more `)` than `(` before it.
 */
function bareAddressEnd(text: string, from: number, inBracket: boolean): number {
  let end = from;
  let balance = 0;
  while (end < text.length && text[end] !== " " && text[end] !== "\t" && text[end] !== "<" && !(inBracket && (text[end] === "[" || text[end] === "]"))) {
    if (text[end] === "(") balance++;
    if (text[end] === ")") balance--;
    end++;
  }
  for (;;) {
    const last = text[end - 1];
    if (".,:;!?*_~".includes(last)) end--;
    else if (last === ")" && balance < 0) {
      end--;
      balance++;
    } else return end;
  }
}

/**
 * Match delimiters into emphasis by CommonMark's "process emphasis" procedure, with GFM's
 * two-tilde strikethrough, applying flags to the units between each matched pair. Only
 * delimiters from `bottom` up take part, so a link's text is matched within its brackets.
 */
function processEmphasis(segments: Unit[][], stack: Delimiter[], bottom = 0): void {
  // Keyed by the closer's character, whether it can open, and its length mod 3: the segment
  // below which no opener for such a closer can be found.
  const openersBottom = new Map<string, number>();
  let current = bottom;
  while (current < stack.length) {
    const closer = stack[current];
    if (!closer.canClose) {
      current++;
      continue;
    }
    const key = `${closer.char}${closer.canOpen ? "o" : ""}${closer.length % 3}`;
    const floor = openersBottom.get(key) ?? -1;
    let found = -1;
    for (let index = current - 1; index >= bottom && stack[index].segment > floor; index--) {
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
  const styles: (TextStyle | undefined)[] = [];
  for (const range of ranges ?? []) {
    const end = Math.min(text.length, range.start + range.length);
    for (let k = Math.max(0, range.start); k < end; k++) styles[k] = range.style;
  }
  // A character has one link: where an OSC 8 link touches a Markdown link's text, no Markdown link is made.
  // `linked[k]` counts the characters before `k` that an OSC 8 link covers, so that nested brackets are not each scanned.
  const linked = [0];
  for (let k = 0; k < text.length; k++) linked.push(linked[k] + (styles[k]?.link !== undefined ? 1 : 0));
  const touchesOsc8 = (from: number, to: number): boolean => linked[to] > linked[from];

  let stops: Int32Array | undefined;
  const destinationStopsOnce = (): Int32Array => (stops ??= destinationStops(text));

  const segments: Unit[][] = [[]];
  const stack: Delimiter[] = [];
  const brackets: Bracket[] = [];
  const push = (ch: string, at: number, flags = 0): void => {
    segments[segments.length - 1].push({ ch, at, flags });
  };
  const pushTyped = (from: number, count: number): void => {
    for (let k = 0; k < count; k++) push(text[from + k], from + k);
  };
  /** Push an address that links to itself. */
  const pushAddress = (from: number, to: number): void => {
    const link = { destination: text.slice(from, to) };
    for (let k = from; k < to; k++) segments[segments.length - 1].push({ ch: text[k], at: k, flags: 0, link });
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

    if (ch === "<") {
      const close = text.indexOf(">", index + 1);
      const address = close < 0 ? "" : text.slice(index + 1, close);
      if (hasScheme(address, ["http://", "https://", "mailto:"]) && !/[\s<]/.test(address) && !touchesOsc8(index + 1, close)) {
        pushAddress(index + 1, close);
        // The brackets open around it can no longer make links.
        for (const bracket of brackets) bracket.active = false;
        index = close + 1;
        continue;
      }
    }

    // As in GitHub Flavored Markdown, a bare address inside a link's text is not a link of its own. While a
    // `[` is open, the address ends before a `]`, which may still close it; if the bracket becomes a link,
    // that link is set over the address's units.
    if (ch === "h" && (text.startsWith("http://", index) || text.startsWith("https://", index))) {
      const end = bareAddressEnd(text, index, brackets.length > 0);
      if (hasScheme(text.slice(index, end), ["http://", "https://"]) && !touchesOsc8(index, end)) {
        pushAddress(index, end);
        index = end;
        continue;
      }
    }

    if (ch === "[" || (ch === "!" && text[index + 1] === "[")) {
      const n = ch === "[" ? 1 : 2;
      segments.push([]);
      pushTyped(index, n);
      brackets.push({ segment: segments.length - 1, bottom: stack.length, textAt: index + n, active: true });
      segments.push([]);
      index += n;
      continue;
    }

    const bracket = ch === "]" ? brackets.pop() : undefined;
    if (bracket) {
      const read =
        text[index + 1] === "(" && bracket.active && !touchesOsc8(bracket.textAt, index) ? readDestination(text, index + 1, destinationStopsOnce) : null;
      if (read) {
        // An image is its alt text as a link. Emphasis in the text is matched within the brackets.
        processEmphasis(segments, stack, bracket.bottom);
        stack.length = bracket.bottom;
        segments[bracket.segment] = [];
        for (let segment = bracket.segment + 1; segment < segments.length; segment++) {
          for (const unit of segments[segment]) unit.link = read.link;
        }
        for (const outer of brackets) outer.active = false;
        segments.push([]);
        index = read.end;
        continue;
      }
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

  let content = "";
  const spans: MarkdownSpan[] = [];
  let open: { span: MarkdownSpan; unit: Unit; style: TextStyle | undefined } | undefined;
  for (const unit of segments.flat()) {
    const offset = content.length;
    content += unit.ch;
    const style = styles[unit.at];
    if (unit.flags === 0 && unit.link === undefined && style === undefined) {
      open = undefined;
      continue;
    }
    if (open && open.unit.flags === unit.flags && open.unit.link === unit.link && sameValue(open.style, style)) {
      open.span.length++;
      continue;
    }
    const span: MarkdownSpan = { start: offset, length: 1 };
    if (unit.flags & BOLD) span.bold = true;
    if (unit.flags & ITALIC) span.italic = true;
    if (unit.flags & STRIKE) span.strike = true;
    if (unit.flags & CODE) span.code = true;
    if (unit.link) span.link = unit.link;
    if (style) span.style = style;
    spans.push(span);
    open = { span, unit, style };
  }
  return { text: content, spans };
}
