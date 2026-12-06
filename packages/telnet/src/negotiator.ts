import {
  DO,
  DONT,
  IAC,
  OPT_CHARSET,
  OPT_ECHO,
  OPT_EOR,
  OPT_NAWS,
  OPT_NEW_ENVIRON,
  OPT_TTYPE,
  SB,
  SE,
  WILL,
  WONT,
} from "./constants.js";
import type { NegotiationVerb, TelnetEvent } from "./parser.js";

export interface NegotiatorOptions {
  clientName: string;
  clientVersion: string;
  terminalType: string;
  secure: boolean;
  cols: number;
  rows: number;
}
export type Encoding = "utf-8" | "latin1";
export type NegotiatorEffect =
  | { kind: "send"; bytes: Uint8Array }
  | { kind: "echo"; hidden: boolean }
  | { kind: "charset"; encoding: Encoding };

const MIN_COLS = 20;
const MIN_ROWS = 10;
const MAX_SIZE = 65535;
const TTYPE_SEND = 1;
const TTYPE_IS = 0;

/** MTTS bits: ANSI 1, UTF-8 4, 256 colors 8, truecolor 256, MNES 512, TLS 2048. */
export function mttsValue(secure: boolean): number {
  return 1 + 4 + 8 + 256 + 512 + (secure ? 2048 : 0);
}

/** What the client agrees to: `local` answers DO with WILL, `remote` answers WILL with DO. */
interface OptionEntry {
  local?: true;
  remote?: true;
}

const OPTIONS: ReadonlyMap<number, OptionEntry> = new Map([
  [OPT_TTYPE, { local: true }],
  [OPT_NAWS, { local: true }],
  [OPT_NEW_ENVIRON, { local: true }],
  [OPT_CHARSET, { remote: true }],
  [OPT_ECHO, { remote: true }],
  [OPT_EOR, { remote: true }],
]);

const command = (verb: number, option: number): NegotiatorEffect => ({
  kind: "send",
  bytes: Uint8Array.from([IAC, verb, option]),
});

const clampSize = (value: number, min: number): number => Math.min(MAX_SIZE, Math.max(min, Math.floor(value)));

export class Negotiator {
  private cols: number;
  private rows: number;
  private ttypeStep = 0;
  private readonly localEnabled = new Set<number>();
  private readonly remoteEnabled = new Set<number>();
  private readonly lastLocalRequest = new Map<number, NegotiationVerb>();
  private readonly lastRemoteRequest = new Map<number, NegotiationVerb>();

  constructor(private readonly options: NegotiatorOptions) {
    this.cols = clampSize(options.cols, MIN_COLS);
    this.rows = clampSize(options.rows, MIN_ROWS);
  }

  handle(event: Exclude<TelnetEvent, { kind: "data" }>): NegotiatorEffect[] {
    switch (event.kind) {
      case "command":
        return [];
      case "negotiate":
        return this.negotiate(event.verb, event.option);
      case "subnegotiation":
        return this.subnegotiate(event.option, event.data);
    }
  }

  resize(cols: number, rows: number): NegotiatorEffect[] {
    this.cols = clampSize(cols, MIN_COLS);
    this.rows = clampSize(rows, MIN_ROWS);
    return this.localEnabled.has(OPT_NAWS) ? [this.windowSize()] : [];
  }

  private negotiate(verb: NegotiationVerb, option: number): NegotiatorEffect[] {
    const remoteSide = verb === WILL || verb === WONT;
    const last = remoteSide ? this.lastRemoteRequest : this.lastLocalRequest;
    if (last.get(option) === verb) return [];
    last.set(option, verb);

    const entry = OPTIONS.get(option);
    switch (verb) {
      case WILL:
        if (!entry?.remote) return [command(DONT, option)];
        this.remoteEnabled.add(option);
        return option === OPT_ECHO
          ? [command(DO, option), { kind: "echo", hidden: true }]
          : [command(DO, option)];
      case WONT:
        if (!this.remoteEnabled.delete(option)) return [];
        return option === OPT_ECHO
          ? [command(DONT, option), { kind: "echo", hidden: false }]
          : [command(DONT, option)];
      case DO:
        if (!entry?.local) return [command(WONT, option)];
        this.localEnabled.add(option);
        return option === OPT_NAWS ? [command(WILL, option), this.windowSize()] : [command(WILL, option)];
      case DONT:
        if (!this.localEnabled.delete(option)) return [];
        return [command(WONT, option)];
    }
  }

  private subnegotiate(option: number, data: Uint8Array): NegotiatorEffect[] {
    if (option === OPT_TTYPE && this.localEnabled.has(OPT_TTYPE) && data[0] === TTYPE_SEND) {
      return [this.terminalType()];
    }
    return [];
  }

  private terminalType(): NegotiatorEffect {
    const names = [this.options.clientName, this.options.terminalType, `MTTS ${mttsValue(this.options.secure)}`];
    const name = names[Math.min(this.ttypeStep, names.length - 1)];
    this.ttypeStep++;
    const text = Array.from(name, (c) => c.charCodeAt(0));
    return { kind: "send", bytes: Uint8Array.from([IAC, SB, OPT_TTYPE, TTYPE_IS, ...text, IAC, SE]) };
  }

  private windowSize(): NegotiatorEffect {
    const sizeBytes = [this.cols >> 8, this.cols & 0xff, this.rows >> 8, this.rows & 0xff].flatMap((b) =>
      b === IAC ? [IAC, IAC] : [b],
    );
    return { kind: "send", bytes: Uint8Array.from([IAC, SB, OPT_NAWS, ...sizeBytes, IAC, SE]) };
  }
}
