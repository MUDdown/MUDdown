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

const GA = 249;
const MARKDOWN_NAME = "MARKDOWN";
const LINK_NAMES = [
  "OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND", "OSC_HYPERLINKS_PROMPT", "OSC_HYPERLINKS_GMCP", "OSC_HYPERLINKS_LOCAL",
  "OSC_HYPERLINKS_STYLE_BASIC", "OSC_HYPERLINKS_STYLE_STATES", "OSC_HYPERLINKS_TOOLTIP", "OSC_HYPERLINKS_MENU",
  "OSC_HYPERLINKS_VISIBILITY", "OSC_HYPERLINKS_SPOILER", "OSC_HYPERLINKS_DISABLED", "OSC_HYPERLINKS_SELECTION",
  "OSC_HYPERLINKS_COMPACT", "OSC_HYPERLINKS_PRESETS",
];

/**
 * One invented room that sends one of every kind of link, each on a line that says what it is, for trying
 * `/connect` by hand. It asks for the capability variables, then plays the room without waiting for the answers;
 * it expects nothing back but the option reply. The hostile links come last: none of them may do anything.
 */
export function linksDemoScript(): StubStep[] {
  const line = (label: string, text: string): StubStep => ({ send: `${label}: ${text}\r\n` });
  return [
    { send: bytes(IAC, DO, NEW_ENVIRON) },
    { expect: bytes(IAC, WILL, NEW_ENVIRON) },
    { send: sub(NEW_ENVIRON, SEND, USERVAR, MARKDOWN_NAME, ...LINK_NAMES.flatMap((name) => [USERVAR, name])) },
    { wait: 300 },
    { send: "\x1b[1;33mThe Lantern Hall\x1b[0m\r\nA round hall lit by a ring of brass lanterns. Every line below is one kind of link.\r\n\r\n" },
    { send: osc8Open("preset:warning", { s: { c: "orange", b: true } }) + OSC8_END },
    line("send", osc8("send:look", "look around")),
    line("prompt", osc8("prompt:say hello to ", "say hello to ...")),
    line("local (does nothing)", osc8("local:note", "a note")),
    line("web https", osc8("https://example.com/lanterns", "the lantern guild")),
    line("web http", osc8("http://example.com/", "an old web page")),
    line("mail", osc8("mailto:keeper@example.com?subject=Lanterns", "write to the keeper")),
    line("style colour, background, bold, italic", osc8("send:look", "styled", { style: { color: "#ff6600", bg: "#222222", bold: true, italic: true } })),
    line("style lines", osc8("send:look", "underline dotted, overline, strikethrough", { style: { underline: "dotted", overline: true, strikethrough: true, "text-decoration-color": "red" } })),
    line("style states (hover, active, focus, visited)", osc8("send:look", "point at me, press me, click me", { style: { color: "blue", hover: { color: "red" }, active: { bg: "yellow" }, "focus-visible": { underline: "wavy" }, visited: { color: "purple" } } })),
    line("tooltip", osc8("send:look", "the brass lantern", { tooltip: "Look at the brass lantern" })),
    line("menu with a title", osc8("send:examine lantern", "a lantern with a menu", { title: { text: "Brass lantern", style: { bold: true } }, menu: [{ Examine: "send:examine lantern" }, { Light: "send:light lantern" }, "-", { "Ask the keeper": "prompt:ask keeper about " }, { "Open the guild page": "https://example.com/lanterns" }] })),
    line(
      "radio group (stance)",
      osc8("send:stance%20bold", "bold", { selection: { group: "stance", value: "bold" } }) + " " +
        osc8("send:stance%20steady", "steady", { selection: { group: "stance", value: "steady", selected: true } }) + " " +
        osc8("send:stance%20careful", "careful", { selection: { group: "stance", value: "careful" } }),
    ),
    line(
      "checklist (local, ticked on the page only)",
      osc8("local:oil", "oil the hinges", { selection: { group: "chores", value: "oil", exclusive: false } }) + " " +
        osc8("local:wick", "trim the wicks", { selection: { group: "chores", value: "wick", exclusive: false } }),
    ),
    line("spoiler", osc8("local:riddle", "the answer is a candle", { spoiler: true })),
    line("disabled", osc8("send:unlock", "a locked door", { disabled: true, tooltip: "Needs the brass key", style: { disabled: { color: "gray", strikethrough: true } } })),
    line("short names", osc8("send:look", "short names", { s: { c: "green", b: true, h: { c: "red" } }, t: "Written with short names" })),
    line("preset", osc8("send:look?preset=warning", "a link that uses the warning preset")),
    line("visibility, hides at the next prompt", osc8("send:look", "a hint that goes away", { visibility: { action: "conceal", expire: { prompt: true } } })),
    line("visibility, appears after 5 seconds", osc8("send:look", "a hint that appears", { visibility: { action: "reveal", delay: 5000 } })),
    line("visibility, deletes its line when used", osc8("send:look", "click to delete this line", { visibility: { action: "conceal", wholeline: true } })),
    line("visibility, appears after you send a command", osc8("send:look", "a hint that waits for you", { visibility: { action: "reveal", expire: { input: true } } })),
    line("visibility, hides at the next text", osc8("send:look", "a hint that hides at the next text", { visibility: { action: "conceal", expire: { output: true, outputDelay: 1000 } } })),
    line("visibility, shown once, hides when used", osc8("send:look", "a one-time prompt", { visibility: { action: "reveal-then-conceal", delay: 1000 } })),
    { send: MD_ON + '[a Markdown link](<send:look> "Look around")\r\n- [ ] [a task link](<send:open gate>) before dark\r\n' + MD_OFF },
    line("markup as link text (works: sends look; the markup shows as text)", osc8("send:look", "<script>alert(1)</script>")),
    { send: MD_ON + "Markdown markup as link text (works: sends look; the markup shows as text): [<script>alert(1)</script>](<send:look>)\r\n" + MD_OFF },
    { send: "\r\nHostile links. None may do anything; each shows its text and nothing more.\r\n" },
    line("javascript:", osc8("javascript:alert(1)", "javascript link")),
    line("data:", osc8("data:text/html,<script>alert(1)</script>", "data link")),
    line("cmd: (a MUDdown game link)", osc8("cmd:drop all", "cmd link")),
    line("telnet:", osc8("telnet:example.com:23", "telnet link")),
    line("send: with a line end (%0A)", osc8("send:a%0Ab", "send with a line break")),
    {
      send:
        MD_ON +
        "Markdown javascript: [javascript link](<javascript:alert(1)>)\r\n" +
        "Markdown data: [data link](<data:text/html,x>)\r\n" +
        "Markdown cmd: (a MUDdown game link): [cmd link](<cmd:drop all>)\r\n" +
        "Markdown telnet: [telnet link](<telnet:example.com:23>)\r\n" +
        "Markdown send: with a line end (%0A): [send with a line break](<send:a%0Ab>)\r\n" +
        MD_OFF,
    },
    { send: "\r\n> " },
    { send: bytes(IAC, GA) },
    { wait: 1500 },
    { send: "The lanterns flicker.\r\n> " },
    { send: bytes(IAC, GA) },
  ];
}
