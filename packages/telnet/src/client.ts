import { AnsiParser } from "./ansi.js";
import { EOR, GA } from "./constants.js";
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

export type ClientEvent = { kind: "send"; bytes: Uint8Array } | { kind: "echo"; hidden: boolean } | TrackerEvent;

export class TelnetClient {
  private readonly parser = new TelnetParser();
  private readonly negotiator: Negotiator;
  private readonly decoder: TolerantDecoder;
  private readonly ansi = new AnsiParser();
  private readonly lines = new LineAssembler();
  private readonly markdown: boolean;
  private readonly tracker: MarkdownTracker;

  constructor(options: TelnetClientOptions) {
    this.negotiator = new Negotiator(options);
    this.decoder = new TolerantDecoder(options.encoding ?? "utf-8");
    this.markdown = options.markdown === true;
    this.tracker = new MarkdownTracker({ enabled: this.markdown });
  }

  receive(chunk: Uint8Array): ClientEvent[] {
    const out: ClientEvent[] = [];
    for (const event of this.parser.push(chunk)) {
      if (event.kind === "data") {
        out.push(...this.tracker.push(this.lines.push(this.ansi.push(this.decoder.decode(event.bytes)))));
      } else if (event.kind === "command" && (event.command === GA || event.command === EOR)) {
        out.push(...this.tracker.push(this.lines.push(this.ansi.push(this.decoder.flush()))));
        out.push(...this.tracker.push(this.lines.promptMark()));
        // With Markdown on, text ended by GA or EOR is a prompt and what follows starts a new line.
        if (this.markdown) out.push(...this.cut());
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
