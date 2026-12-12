import { readFileSync } from "node:fs";
import type { Color, MarkdownLine, MarkdownSpan, TextRun, TextStyle } from "@muddown/shared";

export interface Vector {
  id: string;
  group: string;
  rule: string;
  input: Array<string | { telnet: "GA" | "EOR" }>;
  messages: Record<string, unknown>[];
  lines: Record<string, unknown>[];
}

const VECTORS_URL = new URL("../../spec/standards/markdown-text/markdown-test-vectors.json", import.meta.url);

export function loadVectors(): Vector[] {
  const file: { vectors: Vector[] } = JSON.parse(readFileSync(VECTORS_URL, "utf8"));
  return file.vectors;
}

const ON = "\u001b]67;1\u001b\\";
const OFF = "\u001b]67;0\u001b\\";

/** The Markdown lines of a vector the reader can run alone, or null. */
export function readerLines(vector: Vector): string[] | null {
  if (vector.input.length !== 1) return null;
  const input = vector.input[0];
  if (typeof input !== "string" || !input.startsWith(ON) || !input.endsWith(OFF)) return null;
  const body = input.slice(ON.length, input.length - OFF.length);
  if (body.includes("\u001b") || body.includes("\u0007")) return null;
  if (!vector.lines.every((line) => line.message === 0)) return null;
  const pieces = body.split("\n").map((piece) => (piece.endsWith("\r") ? piece.slice(0, -1) : piece));
  if (body.endsWith("\n")) pieces.pop();
  return pieces;
}

function sgrColor(color: Color, base: 30 | 40): string {
  if (color.kind === "rgb") return `${base + 8};2;${color.r};${color.g};${color.b}`;
  if (color.index < 8) return String(base + color.index);
  if (color.index < 16) return String(base + 60 + color.index - 8);
  return `${base + 8};5;${color.index}`;
}

/** The address of each link key, for text that came through the telnet stream; a style's link is otherwise the address itself. */
type Destinations = ReadonlyMap<string, string>;

function styleFields(style: TextStyle, destinations?: Destinations): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (style.fg) fields.fg = sgrColor(style.fg, 30);
  if (style.bg) fields.bg = sgrColor(style.bg, 40);
  if (style.underline) fields.underline = true;
  if (style.inverse) fields.reverse = true;
  if (style.link !== undefined) fields.link = { destination: destinations?.get(style.link) ?? style.link };
  return fields;
}

function toVectorSpan(span: MarkdownSpan, destinations?: Destinations): Record<string, unknown> {
  const { style, ...rest } = span;
  return style ? { ...rest, ...styleFields(style, destinations) } : { ...rest };
}

function withSpans(record: Record<string, unknown>, spans: MarkdownSpan[] | undefined, destinations?: Destinations): Record<string, unknown> {
  if (spans && spans.length > 0) record.spans = spans.map((span) => toVectorSpan(span, destinations));
  return record;
}

/** A line record in the vectors' shape. `message` is the vector's message index. */
export function toVectorLine(line: MarkdownLine, message: number, destinations?: Destinations): Record<string, unknown> {
  const record: Record<string, unknown> = { kind: line.kind, message };
  if (line.quote) record.quote = line.quote;
  if (line.section) record.section = line.section;
  switch (line.kind) {
    case "blank":
    case "rule":
      record.text = "";
      return record;
    case "tableHeader":
      record.align = line.align;
      record.cells = line.cells.map((cell) => withSpans({ text: cell.text }, cell.spans, destinations));
      return record;
    case "tableRow":
      record.cells = line.cells.map((cell) => withSpans({ text: cell.text }, cell.spans, destinations));
      return record;
    case "heading":
      record.level = line.level;
      break;
    case "item":
      record.list = line.list;
      record.marker = line.marker;
      if (line.marker === "ordered") record.number = line.number;
      if (line.task) record.task = line.task;
      break;
    case "continuation":
      record.list = line.list;
      break;
    case "code":
      if (line.language !== undefined) record.language = line.language;
      break;
    case "summary":
      if (line.open) record.open = true;
      break;
    case "paragraph":
      break;
  }
  record.text = line.text;
  return withSpans(record, line.spans, destinations);
}

/** A plain line's runs in the vectors' shape: { kind: "plain", text, spans? }. */
export function toVectorPlain(runs: TextRun[], destinations?: Destinations): Record<string, unknown> {
  const spans: Record<string, unknown>[] = [];
  let text = "";
  for (const run of runs) {
    const fields = run.style ? styleFields(run.style, destinations) : {};
    if (run.text.length > 0 && Object.keys(fields).length > 0) {
      spans.push({ start: text.length, length: run.text.length, ...fields });
    }
    text += run.text;
  }
  const record: Record<string, unknown> = { kind: "plain", text };
  if (spans.length > 0) record.spans = spans;
  return record;
}
