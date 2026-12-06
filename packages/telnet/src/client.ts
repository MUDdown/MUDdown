import type { TextRun } from "@muddown/shared";
import { AnsiParser } from "./ansi.js";
import { EOR, GA } from "./constants.js";
import { TolerantDecoder, encodeLine } from "./decoder.js";
import { LineAssembler } from "./lines.js";
import { Negotiator } from "./negotiator.js";
import type { Encoding, NegotiatorEffect, NegotiatorOptions } from "./negotiator.js";
import { TelnetParser } from "./parser.js";

export interface TelnetClientOptions extends NegotiatorOptions {
  encoding?: Encoding;
}

export type ClientEvent =
  | { kind: "send"; bytes: Uint8Array }
  | { kind: "line"; runs: TextRun[]; replaces: boolean }
  | { kind: "prompt"; runs: TextRun[]; replaces: boolean }
  | { kind: "echo"; hidden: boolean }
  | { kind: "bell" }
  | { kind: "osc"; code: number; data: string };

export class TelnetClient {
  private readonly parser = new TelnetParser();
  private readonly negotiator: Negotiator;
  private readonly decoder: TolerantDecoder;
  private readonly ansi = new AnsiParser();
  private readonly lines = new LineAssembler();

  constructor(options: TelnetClientOptions) {
    this.negotiator = new Negotiator(options);
    this.decoder = new TolerantDecoder(options.encoding ?? "utf-8");
  }

  receive(chunk: Uint8Array): ClientEvent[] {
    const out: ClientEvent[] = [];
    for (const event of this.parser.push(chunk)) {
      if (event.kind === "data") {
        out.push(...this.lines.push(this.ansi.push(this.decoder.decode(event.bytes))));
      } else if (event.kind === "command" && (event.command === GA || event.command === EOR)) {
        out.push(...this.lines.push(this.ansi.push(this.decoder.flush())));
        out.push(...this.lines.promptMark());
      } else {
        out.push(...this.fromEffects(this.negotiator.handle(event)));
      }
    }
    return out;
  }

  quiet(): ClientEvent[] {
    return this.lines.quiet();
  }

  sendLine(text: string): ClientEvent[] {
    return [...this.lines.inputSent(), { kind: "send", bytes: encodeLine(text, this.decoder.encoding) }];
  }

  resize(cols: number, rows: number): ClientEvent[] {
    return this.fromEffects(this.negotiator.resize(cols, rows));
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
