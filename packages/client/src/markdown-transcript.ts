import type { LinkPresets, LinkRecord, LinkTable, MarkdownLink, MessageMark, ServerMessage, TableHints, UpdateMessage } from "@muddown/shared";
import { LineReader } from "@muddown/parser";
import type { ReadResult } from "@muddown/parser";
import { readLink } from "@muddown/telnet";
import type { LinkFeature } from "@muddown/telnet";
import { MarkdownDrawer, isCount, isObject, validMark, validStyles } from "./markdown-html.js";
import type { DrawStep, LinkPolicy, TelnetLinks } from "./markdown-html.js";

/** A block holds at most this many lines, so that the page can trim it. */
const MAX_BLOCK_LINES = 1000;

export interface MarkdownPart {
  message: string;            // id of the message's first envelope
  first: boolean;             // this is the message's first part
  sameBlock: boolean;         // nothing was shown since the part before it: add to that part's block
  steps: DrawStep[];
  results: ReadResult[];      // what the reader returned, line by line
  mark?: MessageMark;         // first part only; validated
  links: LinkTable;           // every record drawn in this part, OSC 8 and Markdown
}

export interface MarkdownChange { message: string; mark?: MessageMark | "none"; tasks: Array<{ task: number; done: boolean }> }

/** The message parts are being added to. */
interface Current {
  message: string;
  reader: LineReader;
  drawer: MarkdownDrawer;
  /** The links of the part being drawn. */
  links: PartLinks;
  /** Lines in the block the last part went to. */
  blockLines: number;
  /** Something was shown since the last part. */
  shownSince: boolean;
}

/**
 * The links of one message: one instance lives for the whole message. `table` holds the records drawn in the
 * current part, OSC 8 and Markdown, and `begin` starts it again for each part.
 */
class PartLinks implements TelnetLinks {
  table: LinkTable = {};
  /** OSC 8 records of every envelope of the message so far; a redrawn line may hold a key from an earlier one. */
  private readonly source = new Map<string, LinkRecord>();
  private presets: LinkPresets | undefined;

  constructor(private readonly features: ReadonlySet<LinkFeature>, private readonly counter: { next: number }) {}

  /** The next part's envelope: its OSC 8 records and the presets in force for its Markdown links. */
  begin(meta: ServerMessage["meta"]): void {
    this.table = {};
    if (isObject(meta?.links)) for (const [key, record] of Object.entries(meta.links)) this.source.set(key, record);
    this.presets = isObject(meta?.presets) ? meta.presets : undefined;
  }

  has(key: string): boolean {
    const record = this.source.get(key);
    if (record === undefined) return false;
    this.table[key] = record;
    return true;
  }

  fromMarkdown(link: MarkdownLink): string | null {
    const record = readLink(link.destination, { features: this.features, presets: this.presets });
    if (record === null) return null;
    const key = `md${++this.counter.next}`;
    this.table[key] = this.features.has("OSC_HYPERLINKS_TOOLTIP") ? withTitle(record, link.title) : record;
    return key;
  }
}

/** A Markdown title is the tooltip unless the destination's configuration gave one. */
function withTitle(record: LinkRecord, title: string | undefined): LinkRecord {
  if (title === undefined || title === "" || record.config?.tooltip !== undefined) return record;
  return { ...record, config: { ...record.config, tooltip: title } };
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
  private readonly features: ReadonlySet<LinkFeature>;
  /** Markdown links drawn so far, over every message. */
  private readonly counter = { next: 0 };
  private current: Current | null = null;
  /** Task count of each message, by its first envelope's id. */
  private readonly tasks = new Map<string, number>();

  constructor(options: { links: LinkPolicy; features?: ReadonlySet<LinkFeature> }) {
    this.links = options.links;
    this.features = options.features ?? new Set();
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
      const links = new PartLinks(this.features, this.counter);
      current = {
        message: message.id,
        reader: new LineReader(),
        drawer: new MarkdownDrawer(this.links === "osc8"
          ? { links: "osc8", telnetLinks: links, table: validTable(meta?.table) }
          : { links: this.links, table: validTable(meta?.table) }),
        links,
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
    current.links.begin(meta);

    const steps: DrawStep[] = [];
    const results: ReadResult[] = [];
    texts.forEach((text, i) => {
      const result = current.reader.line(text, styles?.[i]);
      results.push(result);
      steps.push(...current.drawer.add(result));
    });
    this.tasks.set(current.message, current.drawer.tasks);

    const part: MarkdownPart = { message: current.message, first, sameBlock, steps, results, links: current.links.table };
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
