import type { MessageMark, ServerMessage, StyleRange, TableHints, UpdateMessage } from "@muddown/shared";
import { LineReader } from "@muddown/parser";
import type { ReadResult } from "@muddown/parser";
import { MarkdownDrawer, validMark } from "./markdown-html.js";
import type { DrawStep, LinkPolicy } from "./markdown-html.js";

/** A block holds at most this many lines, so that the page can trim it. */
const MAX_BLOCK_LINES = 1000;

export interface MarkdownPart {
  message: string;            // id of the message's first envelope
  first: boolean;             // this is the message's first part
  sameBlock: boolean;         // nothing was shown since the part before it: add to that part's block
  steps: DrawStep[];
  results: ReadResult[];      // what the reader returned, line by line
  mark?: MessageMark;         // first part only; validated
}

export interface MarkdownChange { message: string; mark?: MessageMark | "none"; tasks: Array<{ task: number; done: boolean }> }

/** The message parts are being added to. */
interface Current {
  message: string;
  reader: LineReader;
  drawer: MarkdownDrawer;
  /** Lines in the block the last part went to. */
  blockLines: number;
  /** Something was shown since the last part. */
  shownSince: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

function validRange(value: unknown): value is StyleRange {
  return isObject(value) && isCount(value.start) && isCount(value.length) && isObject(value.style);
}

/** An envelope's styles when they have one valid array of ranges for each of its lines; otherwise none (spec §6.2.1). */
function validStyles(value: unknown, lines: number): StyleRange[][] | undefined {
  if (!Array.isArray(value) || value.length !== lines) return undefined;
  const styles: StyleRange[][] = [];
  for (const ranges of value) {
    if (!Array.isArray(ranges) || !ranges.every(validRange)) return undefined;
    styles.push(ranges);
  }
  return styles;
}

/** The table hints a value holds, keeping only the values the standard defines. */
function validTable(value: unknown): TableHints | undefined {
  if (!isObject(value)) return undefined;
  const hints: TableHints = {};
  const { grid, stripes, rowHeaders } = value;
  if (grid === "none" || grid === "rows" || grid === "cols" || grid === "all") hints.grid = grid;
  if (stripes === "none" || stripes === "rows") hints.stripes = stripes;
  if (rowHeaders === true) hints.rowHeaders = true;
  return hints;
}

/** Task numbers, counted from 1, that a message with `count` tasks has. */
function taskNumbers(value: unknown, count: number): Set<number> {
  const numbers = new Set<number>();
  if (!Array.isArray(value)) return numbers;
  for (const task of value) if (isCount(task) && task >= 1 && task <= count) numbers.add(task);
  return numbers;
}

/**
 * Keeps a Markdown reader and drawer for the telnet game's message that parts are being added to,
 * and the task count of each message the page shows.
 */
export class MarkdownTranscript {
  private readonly links: LinkPolicy;
  private current: Current | null = null;
  /** Task count of each message, by its first envelope's id. */
  private readonly tasks = new Map<string, number>();

  constructor(options: { links: LinkPolicy }) {
    this.links = options.links;
  }

  /** A narrative message from a telnet game. */
  part(message: ServerMessage): MarkdownPart {
    const meta = message.meta;
    // A telnet game's envelope always holds at least one line: an empty `muddown` is one blank line.
    const texts = message.muddown.split("\n");
    const styles = validStyles(meta?.styles, texts.length);
    const continues = meta?.continues;
    let current = this.current;
    let first = false;
    let sameBlock = false;
    if (current === null || continues === undefined || continues !== current.message) {
      current?.reader.end();
      current = {
        message: message.id,
        reader: new LineReader(),
        drawer: new MarkdownDrawer({ links: this.links, table: validTable(meta?.table) }),
        blockLines: texts.length,
        shownSince: false,
      };
      this.current = current;
      first = true;
    } else if (current.shownSince || current.blockLines + texts.length > MAX_BLOCK_LINES) {
      current.drawer.newBlock();
      current.blockLines = texts.length;
    } else {
      current.blockLines += texts.length;
      sameBlock = true;
    }
    current.shownSince = false;

    const steps: DrawStep[] = [];
    const results: ReadResult[] = [];
    texts.forEach((text, i) => {
      const result = current.reader.line(text, styles?.[i]);
      results.push(result);
      steps.push(...current.drawer.add(result));
    });
    this.tasks.set(current.message, current.drawer.tasks);

    const part: MarkdownPart = { message: current.message, first, sameBlock, steps, results };
    if (first) {
      const mark = validMark(meta?.mark);
      if (mark !== undefined) part.mark = mark;
    }
    return part;
  }

  /** Something else was shown in the output. A prompt also ends a table. */
  shown(what: "prompt" | "other"): void {
    if (this.current === null) return;
    if (what === "prompt") this.current.reader.prompt();
    this.current.shownSince = true;
  }

  /** Null when the target is not known. `tasks` holds only tasks the message has. */
  change(update: UpdateMessage): MarkdownChange | null {
    const { target, mark, check, uncheck } = update.meta.update;
    const count = this.tasks.get(target);
    if (count === undefined) return null;
    const change: MarkdownChange = { message: target, tasks: [] };
    if (mark === "none") change.mark = "none";
    else {
      const valid = validMark(mark);
      if (valid !== undefined) change.mark = valid;
    }
    // A task named in both lists is ignored (spec §6.2.2).
    const done = taskNumbers(check, count);
    const notDone = taskNumbers(uncheck, count);
    for (const task of done) if (!notDone.has(task)) change.tasks.push({ task, done: true });
    for (const task of notDone) if (!done.has(task)) change.tasks.push({ task, done: false });
    change.tasks.sort((a, b) => a.task - b.task);
    return change;
  }

  /** The page no longer shows this message. */
  forget(message: string): void {
    this.tasks.delete(message);
    if (this.current?.message === message) this.current = null;
  }
}
