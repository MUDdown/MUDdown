import {
  DO,
  DONT,
  IAC,
  LINK_FEATURES,
  MARKDOWN_VARIABLE,
  MARKDOWN_VERSION,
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
import type { LinkFeature } from "./constants.js";
import type { NegotiationVerb, TelnetEvent } from "./parser.js";

export interface NegotiatorOptions {
  clientName: string;
  clientVersion: string;
  terminalType: string;
  secure: boolean;
  cols: number;
  rows: number;
  /** Reported as the user variable MARKDOWN: "1" when true, "0" when false or left out. */
  markdown?: boolean;
  /** The link features the client supports, reported as the user variables OSC_HYPERLINKS and the rest. */
  links?: readonly LinkFeature[];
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

const ENV_IS = 0;
const ENV_SEND = 1;
const ENV_INFO = 2;
const ENV_VAR = 0;
const ENV_VALUE = 1;
const ENV_ESC = 2;
const ENV_USERVAR = 3;
const CHARSET_REQUEST = 1;
const CHARSET_ACCEPTED = 2;
const CHARSET_REJECTED = 3;
const CHARSETS: readonly (readonly [string, Encoding])[] = [
  ["UTF-8", "utf-8"],
  ["ISO-8859-1", "latin1"],
  ["US-ASCII", "latin1"],
];

interface EnvName {
  type: number;
  name: string;
}

/** Reads the names of a NEW-ENVIRON SEND; a bare VAR or USERVAR gives an empty name, asking for every variable of its type. */
function parseEnvNames(data: Uint8Array): EnvName[] {
  const names: EnvName[] = [];
  let current: { type: number; chars: number[] } | undefined;
  const finish = () => {
    if (current) names.push({ type: current.type, name: String.fromCharCode(...current.chars) });
  };
  for (let i = 0; i < data.length; i++) {
    const byte = data[i];
    if (byte === ENV_VAR || byte === ENV_USERVAR) {
      finish();
      current = { type: byte, chars: [] };
    } else if (current) {
      current.chars.push(byte === ENV_ESC && i + 1 < data.length ? data[++i] : byte);
    }
  }
  finish();
  return names;
}

/** Escapes NEW-ENVIRON control bytes (0-3) with ESC and doubles IAC. */
const escapeEnv = (text: string): number[] =>
  Array.from(text, (c) => c.charCodeAt(0)).flatMap((b) =>
    b <= ENV_USERVAR ? [ENV_ESC, b] : b === IAC ? [IAC, IAC] : [b],
  );

const charsetReply = (code: number, name: number[]): NegotiatorEffect => ({
  kind: "send",
  bytes: Uint8Array.from([IAC, SB, OPT_CHARSET, code, ...name, IAC, SE]),
});

const command = (verb: number, option: number): NegotiatorEffect => ({
  kind: "send",
  bytes: Uint8Array.from([IAC, verb, option]),
});

const clampSize = (value: number, min: number): number =>
  Number.isNaN(value) ? min : Math.min(MAX_SIZE, Math.max(min, Math.floor(value)));

export class Negotiator {
  private cols: number;
  private rows: number;
  private ttypeStep = 0;
  private charsetName = "UTF-8";
  private readonly localEnabled = new Set<number>();
  private readonly remoteEnabled = new Set<number>();
  private readonly lastLocalRequest = new Map<number, NegotiationVerb>();
  private readonly lastRemoteRequest = new Map<number, NegotiationVerb>();
  /** The link variables the game has asked about, in the order it first asked. */
  private readonly askedLinks = new Set<LinkFeature>();
  private linksOn = true;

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

  /** Tells the game, with INFO, the link variables it has asked about when the player turns links off or on. */
  setLinks(on: boolean): NegotiatorEffect[] {
    if (on === this.linksOn) return [];
    this.linksOn = on;
    if (!this.localEnabled.has(OPT_NEW_ENVIRON) || this.askedLinks.size === 0) return [];
    const body = [...this.askedLinks].flatMap((name) => [ENV_USERVAR, ...escapeEnv(name), ENV_VALUE, ...escapeEnv(this.linkValue(name))]);
    return [{ kind: "send", bytes: Uint8Array.from([IAC, SB, OPT_NEW_ENVIRON, ENV_INFO, ...body, IAC, SE]) }];
  }

  private linkValue(name: LinkFeature): string {
    return this.linksOn && this.options.links?.includes(name) === true ? "1" : "0";
  }

  private negotiate(verb: NegotiationVerb, option: number): NegotiatorEffect[] {
    const remoteSide = verb === WILL || verb === WONT;
    const last = remoteSide ? this.lastRemoteRequest : this.lastLocalRequest;
    // A repeat of the last request for this option and direction is ignored so two peers never loop.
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
        if (option === OPT_TTYPE) this.ttypeStep = 0;
        return [command(WONT, option)];
    }
  }

  private subnegotiate(option: number, data: Uint8Array): NegotiatorEffect[] {
    if (option === OPT_TTYPE && this.localEnabled.has(OPT_TTYPE) && data[0] === TTYPE_SEND) {
      return [this.terminalType()];
    }
    if (option === OPT_NEW_ENVIRON && this.localEnabled.has(OPT_NEW_ENVIRON) && data[0] === ENV_SEND) {
      return [this.environment(data.subarray(1))];
    }
    if (option === OPT_CHARSET && this.remoteEnabled.has(OPT_CHARSET) && data[0] === CHARSET_REQUEST) {
      return this.charsetRequest(data.subarray(1));
    }
    return [];
  }

  private environment(request: Uint8Array): NegotiatorEffect {
    const known = new Map([
      ["CLIENT_NAME", this.options.clientName],
      ["CLIENT_VERSION", this.options.clientVersion],
      ["CHARSET", this.charsetName],
      ["MTTS", String(mttsValue(this.options.secure))],
      ["TERMINAL_TYPE", this.options.terminalType],
    ]);
    const knownUser = new Map([
      [MARKDOWN_VARIABLE, this.options.markdown === true ? String(MARKDOWN_VERSION) : "0"],
      ...LINK_FEATURES.map((name): [string, string] => [name, this.linkValue(name)]),
    ]);
    const table = (type: number) => (type === ENV_VAR ? known : knownUser);
    const every = (type: number): EnvName[] => [...table(type).keys()].map((name) => ({ type, name }));
    const asked = parseEnvNames(request);
    const wanted =
      asked.length > 0
        ? asked.flatMap((entry) => (entry.name === "" ? every(entry.type) : [entry]))
        : [...every(ENV_VAR), ...every(ENV_USERVAR)];
    for (const { type, name } of wanted) {
      if (type !== ENV_USERVAR) continue;
      const feature = LINK_FEATURES.find((candidate) => candidate === name);
      if (feature !== undefined) this.askedLinks.add(feature);
    }
    const body = wanted.flatMap(({ type, name }) => {
      const value = table(type).get(name);
      const head = [type, ...escapeEnv(name)];
      return value === undefined ? head : [...head, ENV_VALUE, ...escapeEnv(value)];
    });
    return { kind: "send", bytes: Uint8Array.from([IAC, SB, OPT_NEW_ENVIRON, ENV_IS, ...body, IAC, SE]) };
  }

  private charsetRequest(request: Uint8Array): NegotiatorEffect[] {
    const ttable = "[TTABLE]";
    const hasTable = request.length >= ttable.length + 1 && ttable.split("").every((c, i) => request[i] === c.charCodeAt(0));
    const list = hasTable ? request.subarray(ttable.length + 1) : request;
    if (list.length === 0) return [charsetReply(CHARSET_REJECTED, [])];
    const separator = list[0];
    const offered: number[][] = [[]];
    for (const byte of list.subarray(1)) {
      if (byte === separator) offered.push([]);
      else offered[offered.length - 1].push(byte);
    }
    const names = offered.filter((name) => name.length > 0).map((name) => String.fromCharCode(...name));
    for (const [wanted, encoding] of CHARSETS) {
      const name = names.find((candidate) => candidate.toUpperCase() === wanted);
      if (name === undefined) continue;
      this.charsetName = name;
      return [charsetReply(CHARSET_ACCEPTED, Array.from(name, (c) => c.charCodeAt(0))), { kind: "charset", encoding }];
    }
    return [charsetReply(CHARSET_REJECTED, [])];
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
