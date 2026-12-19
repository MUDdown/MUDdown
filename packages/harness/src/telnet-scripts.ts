import type { StubStep } from "./telnet-stub.js";

const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;

const ECHO = 1;
const TTYPE = 24;
const NAWS = 31;
const CHARSET = 42;
const NEW_ENVIRON = 39;
const GMCP = 201;
const MXP = 91;
const MSP = 90;
const MSSP = 70;

const bytes = (...values: number[]) => Uint8Array.from(values);
const sub = (option: number, ...body: (number | string)[]) =>
  bytes(IAC, SB, option, ...body.flatMap((part) => (typeof part === "string" ? Array.from(Buffer.from(part, "latin1")) : [part])), IAC, SE);

/**
 * A hand-written login: option negotiation, a menu, a name, a password with echo off, then a room.
 * The text is invented; no real game's text is used. It ends with a line of HTML/MUDdown markup
 * that a client must show as plain text, then a "> " prompt.
 */
export function loginScript(options: { name: string; password: string }): StubStep[] {
  return [
    {
      send: bytes(
        IAC, WILL, CHARSET, IAC, DO, TTYPE, IAC, DO, NEW_ENVIRON, IAC, DO, NAWS,
        IAC, WILL, GMCP, IAC, WILL, MXP, IAC, WILL, MSP, IAC, WILL, MSSP,
      ),
    },
    { expect: bytes(IAC, DO, CHARSET) },
    { expect: bytes(IAC, WILL, TTYPE) },
    { expect: bytes(IAC, WILL, NAWS) },
    { expect: bytes(IAC, DONT, GMCP) },
    { send: sub(CHARSET, 1, " UTF-8 ISO-8859-1 US-ASCII") },
    { send: sub(TTYPE, 1) },
    { expect: sub(CHARSET, 2, "UTF-8") },
    { expect: sub(TTYPE, 0, "MUDdown") },
    { send: "\x1b[32mWelcome\x1b[0m to the Stub MUD\r\n\r\n  [1] Log in\r\n  [2] Create\r\n\r\nChoice [1]: " },
    { expect: "1\r\n" },
    { send: "\r\nCharacter name: " },
    { expect: options.name + "\r\n" },
    { send: "\r\nPassword: " },
    { send: bytes(IAC, WILL, ECHO) },
    { expect: bytes(IAC, DO, ECHO) },
    { expect: options.password + "\r\n" },
    { send: bytes(IAC, WONT, ECHO) },
    { send: "\r\n" },
    { send: "\x1b[1;33mThe Stub Room\x1b[0m\n" },
    { send: "<script>alert(1)</script> <img src=x onerror=alert(1)> [x](cmd:drop all) :::room ```\r\n" },
    { send: "> " },
  ];
}

const USERVAR = 3;
const VALUE = 1;
const IS = 0;
const SEND = 1;

/** The OSC 67 sequences a game sends: `ESC ] 67 ; mode [; parameters] ESC \`. */
export const MD_ON = "\x1b]67;1\x1b\\";
export const MD_OFF = "\x1b]67;0\x1b\\";
export const mdOn = (parameters: string): string => `\x1b]67;1;${parameters}\x1b\\`;
export const mdChange = (parameters: string): string => `\x1b]67;2;${parameters}\x1b\\`;

/** Negotiation that asks for the MARKDOWN user variable and expects `value` back, then the steps given. */
export function markdownScript(steps: StubStep[], value: "0" | "1" = "1"): StubStep[] {
  return [
    { send: bytes(IAC, DO, NEW_ENVIRON) },
    { expect: bytes(IAC, WILL, NEW_ENVIRON) },
    { send: sub(NEW_ENVIRON, SEND, USERVAR, "MARKDOWN") },
    { expect: sub(NEW_ENVIRON, IS, USERVAR, "MARKDOWN", VALUE, value) },
    ...steps,
  ];
}

/** An OSC 8 link's opening sequence. `config` is encoded with encodeURIComponent(JSON.stringify(…)). */
export const osc8Open = (uri: string, config?: object): string =>
  `\x1b]8;;${uri}${config === undefined ? "" : `?config=${encodeURIComponent(JSON.stringify(config))}`}\x1b\\`;
export const OSC8_END = "\x1b]8;;\x1b\\";
/** An OSC 8 link: the opening sequence, the text, the end sequence. */
export const osc8 = (uri: string, text: string, config?: object): string => osc8Open(uri, config) + text + OSC8_END;

/** Negotiation that asks for the names given and expects each value back, then the steps. */
export function linksScript(steps: StubStep[], expected: Record<string, "0" | "1">): StubStep[] {
  const names = Object.keys(expected);
  return [
    { send: bytes(IAC, DO, NEW_ENVIRON) },
    { expect: bytes(IAC, WILL, NEW_ENVIRON) },
    { send: sub(NEW_ENVIRON, SEND, ...names.flatMap((name) => [USERVAR, name])) },
    { expect: sub(NEW_ENVIRON, IS, ...names.flatMap((name) => [USERVAR, name, VALUE, expected[name]])) },
    ...steps,
  ];
}
