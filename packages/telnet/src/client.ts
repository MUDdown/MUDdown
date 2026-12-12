import { AnsiParser } from "./ansi.js";
import type { AnsiEvent } from "./ansi.js";
import { EOR, GA, MARKDOWN_OSC } from "./constants.js";
import { TolerantDecoder, encodeLine } from "./decoder.js";
import { LineAssembler } from "./lines.js";
import { MarkdownTracker } from "./markdown.js";
import type { TrackerEvent } from "./markdown.js";
import { Negotiator } from "./negotiator.js";
import type { Encoding, NegotiatorEffect, NegotiatorOptions } from "./negotiator.js";
import { TelnetParser } from "./parser.js";

export interface TelnetClientOptions extends NegotiatorOptions {
  encoding?: Encoding;
}

/** `prompt-end` comes on every GA or EOR, after the events of the prompt it ends, even when no prompt text was shown. */
export type ClientEvent = { kind: "send"; bytes: Uint8Array } | { kind: "echo"; hidden: boolean } | TrackerEvent | { kind: "prompt-end" };

export class TelnetClient {
  private readonly parser = new TelnetParser();
  private readonly negotiator: Negotiator;
  private readonly decoder: TolerantDecoder;
  private readonly ansi: AnsiParser;
  private readonly lines = new LineAssembler();
  private readonly tracker: MarkdownTracker;

  constructor(options: TelnetClientOptions) {
    this.ansi = options.links === undefined ? new AnsiParser() : new AnsiParser({ links: new Set(options.links) });
    this.negotiator = new Negotiator(options);
    this.decoder = new TolerantDecoder(options.encoding ?? "utf-8");
    this.tracker = new MarkdownTracker({ enabled: options.markdown === true });
  }

  receive(chunk: Uint8Array): ClientEvent[] {
    const out: ClientEvent[] = [];
    for (const event of this.parser.push(chunk)) {
      if (event.kind === "data") {
        out.push(...this.text(this.ansi.push(this.decoder.decode(event.bytes))));
      } else if (event.kind === "command" && (event.command === GA || event.command === EOR)) {
        out.push(...this.text(this.ansi.push(this.decoder.flush())));
        out.push(...this.tracker.push(this.lines.promptMark()));
        // A prompt in a Markdown line, or before an on sequence that waits in it, is final: what follows starts a new line.
        if (this.tracker.markdownInPlay) out.push(...this.cut());
        out.push({ kind: "prompt-end" });
      } else {
        out.push(...this.fromEffects(this.negotiator.handle(event)));
      }
    }
    return out;
  }

  quiet(): ClientEvent[] {
    const out: ClientEvent[] = this.tracker.push(this.lines.quiet());
    // A Markdown line shown after the quiet wait is final: no later text completes it.
    if (out.length > 0 && this.tracker.lineIsMarkdown) out.push(...this.cut());
    return out;
  }

  sendLine(text: string): ClientEvent[] {
    const out: ClientEvent[] = this.tracker.push(this.lines.inputSent());
    out.push(...this.tracker.lineEnded(), { kind: "send", bytes: encodeLine(text, this.decoder.encoding) });
    return out;
  }

  resize(cols: number, rows: number): ClientEvent[] {
    return this.fromEffects(this.negotiator.resize(cols, rows));
  }

  /**
   * Turns links off or on. Off ends any open link and a sequence that opens a link opens none; presets are still
   * defined. Returns the INFO that tells the game the link variables it has asked about, if any.
   */
  setLinks(on: boolean): ClientEvent[] {
    this.ansi.setLinks(on);
    return this.fromEffects(this.negotiator.setLinks(on));
  }

  private text(events: AnsiEvent[]): ClientEvent[] {
    const out: ClientEvent[] = [];
    for (const e of events) {
      // An on or off sequence in the middle of a line waits for its end, so the tracker knows here whether the line is Markdown.
      const lines = this.lines.push([e], this.tracker.lineIsMarkdown);
      out.push(...this.tracker.push(lines));
      // An on sequence right after a plain prompt opens a message at once: the prompt is final.
      const [osc] = lines;
      if (osc?.kind === "osc" && osc.code === MARKDOWN_OSC && osc.lineStart && this.tracker.lineIsMarkdown) this.lines.cut();
    }
    return out;
  }

  private cut(): TrackerEvent[] {
    this.lines.cut();
    return this.tracker.lineEnded();
  }

  private fromEffects(effects: NegotiatorEffect[]): ClientEvent[] {
    const out: ClientEvent[] = [];
    for (const effect of effects) {
      if (effect.kind === "charset") {
        this.decoder.setEncoding(effect.encoding);
      } else {
        out.push(effect);
      }
    }
    return out;
  }
}
