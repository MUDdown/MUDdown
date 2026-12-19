import { MARK_NAMES } from "@muddown/shared";
import type { LinkPresets, LinkTable, MessageMark, StyleRange, TableHints, TextRun } from "@muddown/shared";
import { MARKDOWN_OSC, MAX_MARKDOWN_NAMES, MAX_MARKDOWN_OSC_DATA, MAX_WAITING } from "./constants.js";
import type { LineEvent } from "./lines.js";

export type MarkdownSequence =
  | { kind: "on"; name?: string; mark?: MessageMark; table?: TableHints }
  | { kind: "off" }
  | { kind: "change"; name: string; mark?: MessageMark | "none"; check?: number; uncheck?: number };

const WORD = /^[A-Za-z0-9_-]+$/;
const ID = /^[A-Za-z0-9_-]{1,32}$/;
const HEX_COLOUR = /^[0-9A-Fa-f]{6}$/;
const TASK_NUMBER = /^[0-9]+$/;

function isMarkName(value: string): value is (typeof MARK_NAMES)[number] {
  return MARK_NAMES.some((name) => name === value);
}

function isMark(value: string): boolean {
  return HEX_COLOUR.test(value) || isMarkName(value);
}

function taskNumber(value: string | undefined): number | undefined {
  if (value === undefined || !TASK_NUMBER.test(value)) return undefined;
  const n = Number(value);
  return n >= 1 && n <= 9999 ? n : undefined;
}

/** Collect the parameters, dropping any that breaks the rules for its name; the last one that survives counts. */
function readParams(field: string): Map<string, string> {
  const params = new Map<string, string>();
  for (const pair of field.split(":")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!WORD.test(name) || !WORD.test(value)) continue;
    if (name === "id" && !ID.test(value)) continue;
    if (name === "mark" && value !== "none" && !isMark(value)) continue;
    if (name === "grid" && !["none", "rows", "cols", "all"].includes(value)) continue;
    if (name === "stripes" && value !== "none" && value !== "rows") continue;
    if (name === "rowheaders" && value !== "1") continue;
    if ((name === "check" || name === "uncheck") && taskNumber(value) === undefined) continue;
    params.set(name, value);
  }
  return params;
}

/** Read the data of an OSC 67 sequence (the text after `67;`). Null when the sequence is to be ignored. */
export function parseMarkdownSequence(data: string): MarkdownSequence | null {
  if (data.length > MAX_MARKDOWN_OSC_DATA) return null;
  const first = data.split(";", 1)[0];
  if (first === "0") return { kind: "off" };
  if (first !== "1" && first !== "2") return null;
  const params = readParams(data.split(";")[1] ?? "");
  const name = params.get("id");
  const mark = params.get("mark");

  if (first === "1") {
    const result: MarkdownSequence = { kind: "on" };
    if (name !== undefined) result.name = name;
    if (mark !== undefined && mark !== "none") result.mark = mark;
    const table: TableHints = {};
    const grid = params.get("grid");
    if (grid === "none" || grid === "rows" || grid === "cols" || grid === "all") table.grid = grid;
    const stripes = params.get("stripes");
    if (stripes === "none" || stripes === "rows") table.stripes = stripes;
    if (params.get("rowheaders") === "1") table.rowHeaders = true;
    if (Object.keys(table).length > 0) result.table = table;
    return result;
  }

  if (name === undefined) return null;
  const result: MarkdownSequence = { kind: "change", name };
  if (mark !== undefined) result.mark = mark;
  const check = taskNumber(params.get("check"));
  const uncheck = taskNumber(params.get("uncheck"));
  if (check === undefined || check !== uncheck) {
    if (check !== undefined) result.check = check;
    if (uncheck !== undefined) result.uncheck = uncheck;
  }
  return result;
}

export type TrackerEvent =
  | Exclude<LineEvent, { kind: "presets" }>
  | { kind: "markdown-open"; message: number; name?: string; mark?: MessageMark; table?: TableHints }
  | { kind: "markdown-line"; message: number; text: string; ranges: StyleRange[]; links?: LinkTable; presets?: LinkPresets }
  | { kind: "markdown-close"; message: number }
  | { kind: "markdown-change"; message: number; mark?: MessageMark | "none"; check?: number; uncheck?: number };

type Switch = Extract<MarkdownSequence, { kind: "on" | "off" }>;

/**
 * Follows the OSC 67 sequences in the line stream and reports which lines are Markdown, and in which message.
 * A line is Markdown if Markdown was on at its first character. An on or off sequence in the middle of a line
 * waits for that line's end; a change sequence acts at once.
 */
export class MarkdownTracker {
  private readonly enabled: boolean;
  /** The open message, or undefined while Markdown is off. */
  private message: number | undefined = undefined;
  private nextMessage = 0;
  /** Name to message, least recently used first. */
  private readonly names = new Map<string, number>();
  /** On and off sequences that arrived in the middle of the unfinished line. */
  private waiting: Switch[] = [];
  /** The link presets in force: the last table a presets event brought. */
  private presets: LinkPresets | undefined = undefined;

  constructor(options: { enabled: boolean }) {
    this.enabled = options.enabled;
  }

  push(events: LineEvent[]): TrackerEvent[] {
    const out: TrackerEvent[] = [];
    for (const e of events) {
      if (e.kind === "osc" && e.code === MARKDOWN_OSC) {
        if (!this.enabled) continue;
        const seq = parseMarkdownSequence(e.data);
        if (seq === null) continue;
        if (seq.kind === "change") this.change(seq, out);
        else if (e.lineStart) {
          // The line the waiting sequences belonged to is gone; they come first.
          out.push(...this.lineEnded());
          this.switch(seq, out);
        } else if (this.waiting.length < MAX_WAITING) this.waiting.push(seq);
        else this.waiting[this.waiting.length - 1] = seq;
      } else if (e.kind === "presets") {
        this.presets = e.presets;
      } else if (e.kind === "line") {
        out.push(this.message === undefined ? e : markdownLine(this.message, e, this.presets));
        out.push(...this.lineEnded());
      } else out.push(e);
    }
    return out;
  }

  /** True when the unfinished line began while Markdown was on: a prompt shown now is final. */
  get lineIsMarkdown(): boolean {
    return this.message !== undefined;
  }

  /** True when the unfinished line is Markdown or an on sequence waits in it: a prompt ended by GA or EOR is final. */
  get markdownInPlay(): boolean {
    return this.message !== undefined || this.waiting.at(-1)?.kind === "on";
  }

  /** The assembler forgot its unfinished line (after a final prompt, or after input was sent). */
  lineEnded(): TrackerEvent[] {
    const out: TrackerEvent[] = [];
    for (const seq of this.waiting) this.switch(seq, out);
    this.waiting = [];
    return out;
  }

  private switch(seq: Switch, out: TrackerEvent[]): void {
    if (this.message !== undefined) out.push({ kind: "markdown-close", message: this.message });
    this.message = undefined;
    if (seq.kind === "off") return;
    const message = this.nextMessage++;
    this.message = message;
    const open: Extract<TrackerEvent, { kind: "markdown-open" }> = { kind: "markdown-open", message };
    if (seq.name !== undefined) {
      open.name = seq.name;
      this.names.delete(seq.name);
      this.names.set(seq.name, message);
      if (this.names.size > MAX_MARKDOWN_NAMES) {
        const oldest = this.names.keys().next();
        if (!oldest.done) this.names.delete(oldest.value);
      }
    }
    if (seq.mark !== undefined) open.mark = seq.mark;
    if (seq.table !== undefined) open.table = seq.table;
    out.push(open);
  }

  private change(seq: Extract<MarkdownSequence, { kind: "change" }>, out: TrackerEvent[]): void {
    const message = this.names.get(seq.name);
    if (message === undefined) return;
    if (seq.mark === undefined && seq.check === undefined && seq.uncheck === undefined) return;
    const change: Extract<TrackerEvent, { kind: "markdown-change" }> = { kind: "markdown-change", message };
    if (seq.mark !== undefined) change.mark = seq.mark;
    if (seq.check !== undefined) change.check = seq.check;
    if (seq.uncheck !== undefined) change.uncheck = seq.uncheck;
    out.push(change);
  }
}

function markdownLine(message: number, line: { runs: TextRun[]; links?: LinkTable }, presets: LinkPresets | undefined): TrackerEvent {
  const ranges: StyleRange[] = [];
  let text = "";
  for (const run of line.runs) {
    if (run.style) ranges.push({ start: text.length, length: run.text.length, style: run.style });
    text += run.text;
  }
  const event: Extract<TrackerEvent, { kind: "markdown-line" }> = { kind: "markdown-line", message, text, ranges };
  if (line.links) event.links = line.links;
  if (presets) event.presets = presets;
  return event;
}
