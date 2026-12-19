import type {
  LinkPresets,
  LinkTable,
  MessageMark,
  ServerMessage,
  SessionMessage,
  StyleRange,
  TableHints,
  TextRun,
  UpdateMessage,
} from "@muddown/shared";
import { MAX_MARKDOWN_NAMES } from "@muddown/telnet";
import type { ClientEvent } from "@muddown/telnet";
import { buildTerminalMessage, linksFor } from "./terminal-message.js";

const MAX_LINES_PER_MESSAGE = 200;

/** The id of a message's first envelope, chosen when its first line is held. */
interface FirstEnvelope {
  id: string;
  shown: boolean;
}

interface MarkdownMessage {
  name?: string;
  mark?: MessageMark;
  table?: TableHints;
  first?: FirstEnvelope;
}

type Held =
  | { kind: "terminal"; lines: TextRun[][]; links: (LinkTable | undefined)[] }
  | {
      kind: "markdown";
      message: MarkdownMessage;
      first: FirstEnvelope;
      lines: string[];
      styles: StyleRange[][];
      links: (LinkTable | undefined)[];
      presets: LinkPresets | undefined;
    };

type MarkdownChange = Extract<ClientEvent, { kind: "markdown-change" }>;

function samePresets(a: LinkPresets | undefined, b: LinkPresets | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));
}

function randomId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/**
 * Turns a telnet client's events into session messages: plain lines and prompts into
 * terminal messages, a game's Markdown into narrative messages and updates.
 */
export class TelnetMessageBuilder {
  private readonly newId: () => string;
  private readonly now: () => string;
  private held: Held | undefined;
  private promptId: string | undefined;
  /** The open message and up to MAX_MARKDOWN_NAMES named ones, oldest first. */
  private readonly messages = new Map<number, MarkdownMessage>();

  constructor(newId: () => string = randomId, now: () => string = () => new Date().toISOString()) {
    this.newId = newId;
    this.now = now;
  }

  /** Messages to emit before this event is acted on. A plain line is held until the next flush. */
  event(event: ClientEvent): SessionMessage[] {
    switch (event.kind) {
      case "line": {
        const out: SessionMessage[] = [];
        if (event.replaces && this.promptId !== undefined) {
          out.push(...this.flush());
          out.push(this.terminal([event.runs], { replaces: this.promptId, links: [event.links] }));
        } else {
          let held = this.held;
          if (held?.kind !== "terminal") {
            out.push(...this.flush());
            held = { kind: "terminal", lines: [], links: [] };
            this.held = held;
          }
          held.lines.push(event.runs);
          held.links.push(event.links);
        }
        this.promptId = undefined;
        return out;
      }
      case "prompt": {
        const out = this.flush();
        const replaces = event.replaces ? this.promptId : undefined;
        const message = this.terminal([event.runs], { prompt: true, replaces, links: [event.links] });
        this.promptId = message.id;
        out.push(message);
        return out;
      }
      case "markdown-open": {
        const message: MarkdownMessage = {};
        if (event.name !== undefined) message.name = event.name;
        if (event.mark !== undefined) message.mark = event.mark;
        if (event.table !== undefined) message.table = event.table;
        this.remember(event.message, message);
        return [];
      }
      case "markdown-line": {
        const out: SessionMessage[] = [];
        const message = this.messages.get(event.message) ?? {};
        let held = this.held;
        if (held?.kind !== "markdown" || held.message !== message || !samePresets(held.presets, event.presets)) {
          out.push(...this.flush());
          message.first ??= { id: this.newId(), shown: false };
          held = { kind: "markdown", message, first: message.first, lines: [], styles: [], links: [], presets: event.presets };
          this.held = held;
        }
        held.lines.push(event.text);
        held.styles.push(event.ranges);
        held.links.push(event.links);
        this.promptId = undefined;
        return out;
      }
      case "markdown-close": {
        const message = this.messages.get(event.message);
        if (message === undefined) return [];
        const out = this.held?.kind === "markdown" && this.held.message === message ? this.flush() : [];
        // Only a named message that was shown can be changed later.
        if (message.name === undefined || message.first === undefined) this.messages.delete(event.message);
        return out;
      }
      case "markdown-change":
        return this.change(event);
      case "send":
      case "echo":
        return this.flush();
      case "bell":
      case "osc": // OSC from untrusted output is ignored in this project.
      case "link": // Records reach messages on the `links` of a line, not here.
      case "prompt-end": // The session reports the end of a prompt.
        return [];
    }
  }

  /** Messages still held, at the end of a batch of events. */
  flush(): SessionMessage[] {
    const held = this.held;
    this.held = undefined;
    if (held === undefined) return [];
    const out: SessionMessage[] = [];
    for (let i = 0; i < held.lines.length; i += MAX_LINES_PER_MESSAGE) {
      const end = i + MAX_LINES_PER_MESSAGE;
      if (held.kind === "terminal") out.push(this.terminal(held.lines.slice(i, end), { links: held.links.slice(i, end) }));
      else out.push(this.narrative(held, held.lines.slice(i, end), held.styles.slice(i, end), held.links.slice(i, end)));
    }
    return out;
  }

  /** The player sent input: the prompt on screen can no longer be replaced. */
  inputSent(): void {
    this.promptId = undefined;
  }

  private terminal(
    lines: TextRun[][],
    options: { prompt?: true; replaces?: string; links?: (LinkTable | undefined)[] },
  ): SessionMessage {
    return buildTerminalMessage(lines, { id: this.newId(), timestamp: this.now(), ...options });
  }

  private narrative(
    held: Extract<Held, { kind: "markdown" }>,
    lines: string[],
    styles: StyleRange[][],
    tables: (LinkTable | undefined)[],
  ): ServerMessage {
    const meta: NonNullable<ServerMessage["meta"]> = {};
    let id: string;
    if (held.first.shown) {
      id = this.newId();
      meta.continues = held.first.id;
    } else {
      id = held.first.id;
      held.first.shown = true;
      if (held.message.mark !== undefined) meta.mark = held.message.mark;
      if (held.message.table !== undefined) meta.table = held.message.table;
    }
    if (styles.some((ranges) => ranges.length > 0)) meta.styles = styles;
    const links = linksFor(
      styles.flatMap((ranges) => ranges.flatMap((range) => (range.style.link === undefined ? [] : [range.style.link]))),
      tables,
    );
    if (links) meta.links = links;
    if (held.presets !== undefined) meta.presets = held.presets;
    const message: ServerMessage = { v: 1, id, type: "narrative", timestamp: this.now(), muddown: lines.join("\n") };
    if (Object.keys(meta).length > 0) message.meta = meta;
    return message;
  }

  private change(event: MarkdownChange): SessionMessage[] {
    const message = this.messages.get(event.message);
    if (message === undefined) return [];
    if (message.first === undefined) {
      // No envelope yet: a mark changes what the first one will carry; a task box has nothing to change.
      if (event.mark === "none") delete message.mark;
      else if (event.mark !== undefined) message.mark = event.mark;
      return [];
    }
    const out = this.flush();
    const update: UpdateMessage["meta"]["update"] = { target: message.first.id };
    if (event.mark !== undefined) update.mark = event.mark;
    if (event.check !== undefined) update.check = [event.check];
    if (event.uncheck !== undefined) update.uncheck = [event.uncheck];
    out.push({ v: 1, id: this.newId(), type: "update", timestamp: this.now(), muddown: "", meta: { update } });
    return out;
  }

  /** Keep a newly opened message, forgetting one its name took over and the oldest beyond the limit. */
  private remember(number: number, message: MarkdownMessage): void {
    if (message.name !== undefined) {
      for (const [n, m] of this.messages) if (m.name === message.name) this.messages.delete(n);
    }
    this.messages.set(number, message);
    let named = 0;
    for (const m of this.messages.values()) if (m.name !== undefined) named++;
    for (const [n, m] of this.messages) {
      if (named <= MAX_MARKDOWN_NAMES) break;
      if (m.name !== undefined) {
        this.messages.delete(n);
        named--;
      }
    }
  }
}
