import { describe, it, expect } from "vitest";
import { TelnetClient } from "../src/client.js";
import type { ClientEvent } from "../src/client.js";
import { DO, DONT, EOR, GA, IAC, SB, SE, WILL, WONT } from "../src/constants.js";

const utf8 = new TextEncoder();
const bytes = (...parts: (number | string)[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "number" ? [p] : [...utf8.encode(p)])));
const make = () => new TelnetClient({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: true, cols: 80, rows: 24 });
const sent = (events: ClientEvent[]) => events.flatMap((e) => (e.kind === "send" ? [...e.bytes] : []));
const shown = (events: ClientEvent[]) => events.filter((e) => e.kind === "line" || e.kind === "prompt");

describe("TelnetClient", () => {
  it("answers a connect burst of eight options in order", () => {
    const burst = bytes(IAC, WILL, 42, IAC, DO, 24, IAC, DO, 39, IAC, DO, 31, IAC, WILL, 201, IAC, WILL, 91, IAC, WILL, 90, IAC, WILL, 70);
    expect(sent(make().receive(burst))).toEqual([...bytes(
      IAC, DO, 42, IAC, WILL, 24, IAC, WILL, 39, IAC, WILL, 31, IAC, SB, 31, 0, 80, 0, 24, IAC, SE,
      IAC, DONT, 201, IAC, DONT, 91, IAC, DONT, 90, IAC, DONT, 70)]);
  });
  it("shows coloured lines with either line ending", () => {
    expect(shown(make().receive(bytes("plain\r\n\x1b[32mgreen\x1b[0m\n")))).toEqual([
      { kind: "line", runs: [{ text: "plain" }], replaces: false },
      { kind: "line", runs: [{ text: "green", style: { fg: { kind: "palette", index: 2 } } }], replaces: false },
    ]);
  });
  it("shows a line of exactly the length limit as one line, with no blank row after it", () => {
    expect(shown(make().receive(bytes("x".repeat(8192) + "\r\n")))).toEqual([
      { kind: "line", runs: [{ text: "x".repeat(8192) }], replaces: false },
    ]);
  });
  it("breaks a line one character over the limit into the full line and the rest", () => {
    expect(shown(make().receive(bytes("x".repeat(8193) + "\r\n")))).toEqual([
      { kind: "line", runs: [{ text: "x".repeat(8192) }], replaces: false },
      { kind: "line", runs: [{ text: "x" }], replaces: false },
    ]);
  });
  it("keeps a real blank line after a full-length line", () => {
    expect(shown(make().receive(bytes("x".repeat(8192) + "\r\n\r\n")))).toEqual([
      { kind: "line", runs: [{ text: "x".repeat(8192) }], replaces: false },
      { kind: "line", runs: [], replaces: false },
    ]);
  });
  it("shows a prompt on GA at once and on quiet otherwise", () => {
    const c = make();
    expect(shown(c.receive(bytes("> ", IAC, GA)))).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
    c.sendLine("look");
    expect(shown(c.receive(bytes("Choice [1]: ")))).toEqual([]);
    expect(shown(c.quiet())).toEqual([{ kind: "prompt", runs: [{ text: "Choice [1]: " }], replaces: false }]);
  });
  it("shows a prompt on EOR", () => {
    expect(shown(make().receive(bytes("> ", IAC, EOR)))).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
  });
  it("shows text still waiting before the line the player sends", () => {
    const c = make();
    c.receive(bytes("Name: "));
    expect(c.sendLine("hero")).toEqual([
      { kind: "prompt", runs: [{ text: "Name: " }], replaces: false },
      { kind: "send", bytes: bytes("hero\r\n") },
    ]);
  });
  it("reports hidden input around a password", () => {
    const c = make();
    expect(c.receive(bytes(IAC, WILL, 1)).filter((e) => e.kind === "echo")).toEqual([{ kind: "echo", hidden: true }]);
    expect(c.receive(bytes(IAC, WONT, 1)).filter((e) => e.kind === "echo")).toEqual([{ kind: "echo", hidden: false }]);
  });
  it("reads UTF-8 and falls back to Latin-1 for invalid bytes, before and after the charset is settled", () => {
    const c = make();
    expect(shown(c.receive(bytes("caf", 0xe9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "café" }], replaces: false }]);
    c.receive(bytes(IAC, WILL, 42, IAC, SB, 42, 1, " UTF-8 ISO-8859-1", IAC, SE));
    expect(shown(c.receive(bytes("caf", 0xc3, 0xa9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "café" }], replaces: false }]);
  });
  it("reads bytes as Latin-1 once CHARSET accepts ISO-8859-1", () => {
    const c = make();
    c.receive(bytes(IAC, WILL, 42, IAC, SB, 42, 1, " ISO-8859-1", IAC, SE));
    expect(shown(c.receive(bytes(0xc3, 0xa9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "Ã©" }], replaces: false }]);
  });
  it("applies the encoding option to reading", () => {
    const c = new TelnetClient({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: true, cols: 80, rows: 24, encoding: "latin1" });
    expect(shown(c.receive(bytes(0xc3, 0xa9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "Ã©" }], replaces: false }]);
  });
  it("releases a held Latin-1 byte before the prompt mark", () => {
    const c = make();
    expect(shown(c.receive(bytes("Entr", 0xe9, IAC, GA)))).toEqual([{ kind: "prompt", runs: [{ text: "Entré" }], replaces: false }]);
    c.sendLine("x");
    expect(shown(c.receive(bytes("\r\nok\r\n")))).toEqual([
      { kind: "line", runs: [], replaces: false },
      { kind: "line", runs: [{ text: "ok" }], replaces: false },
    ]);
  });
  it("sends in the negotiated charset", () => {
    const c = make();
    c.receive(bytes(IAC, WILL, 42, IAC, SB, 42, 1, " ISO-8859-1", IAC, SE));
    expect(sent(c.sendLine("é"))).toEqual([0xe9, 13, 10]);
  });
  it("passes OSC through and keeps the wrapped text", () => {
    const events = make().receive(bytes("\x1b]8;;https://example.com\x1b\\go\x1b]8;;\x1b\\\n"));
    expect(events.filter((e) => e.kind === "osc")).toHaveLength(2);
    expect(shown(events)).toEqual([{ kind: "line", runs: [{ text: "go", style: { link: "l1" } }], replaces: false }]);
  });
  it("gives the same lines when a frame boundary falls anywhere", () => {
    const stream = bytes(IAC, WILL, 1, "a\x1b[1;31mb", 0xc3, 0xa9, "\x1b[0m\r\n", IAC, WONT, 1, "> ", IAC, GA);
    const whole = shown(make().receive(stream));
    for (let i = 1; i < stream.length; i++) {
      const c = make();
      expect(shown([...c.receive(stream.subarray(0, i)), ...c.receive(stream.subarray(i))]), `cut at ${i}`).toEqual(whole);
    }
  });
});

describe("TelnetClient with Markdown", () => {
  const ON = "\x1b]67;1\x1b\\";
  const OFF = "\x1b]67;0\x1b\\";
  const options = { clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: false, cols: 80, rows: 24 };
  const markdown = () => new TelnetClient({ ...options, markdown: true });

  it("reports MARKDOWN as 1 only when the option is on", () => {
    const ask = bytes(IAC, DO, 39, IAC, SB, 39, 1, 3, "MARKDOWN", IAC, SE);
    const reply = (value: string) => [...bytes(IAC, WILL, 39, IAC, SB, 39, 0, 3, "MARKDOWN", 1, value, IAC, SE)];
    expect(sent(markdown().receive(ask))).toEqual(reply("1"));
    expect(sent(new TelnetClient(options).receive(ask))).toEqual(reply("0"));
  });
  it("replaces a line shown after the quiet wait while Markdown is off", () => {
    const client = markdown();
    client.receive(bytes("Ente"));
    expect(client.quiet()).toMatchObject([{ kind: "prompt" }]);
    expect(client.receive(bytes("r name\n"))).toMatchObject([{ kind: "line", runs: [{ text: "Enter name" }], replaces: true }]);
  });
  it("keeps a line shown after the quiet wait as a prompt while Markdown is on", () => {
    const client = markdown();
    client.receive(bytes(`${ON}| a |\n|---|\n> `));
    expect(client.quiet()).toMatchObject([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
    expect(client.receive(bytes("| 2 |\n"))).toEqual([{ kind: "markdown-line", message: 0, text: "| 2 |", ranges: [] }]);
  });
  it("starts a new line after a GA prompt while Markdown is on", () => {
    const client = markdown();
    expect(client.receive(bytes(`${ON}> `, IAC, GA))).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "prompt", runs: [{ text: "> " }], replaces: false },
      { kind: "prompt-end" },
    ]);
    expect(client.receive(bytes("x\n"))).toEqual([{ kind: "markdown-line", message: 0, text: "x", ranges: [] }]);
  });
  it("starts a new line after a plain GA prompt, so an on sequence after it opens the message at once", () => {
    const client = markdown();
    expect(client.receive(bytes("> ", IAC, GA))).toEqual([
      { kind: "prompt", runs: [{ text: "> " }], replaces: false },
      { kind: "prompt-end" },
    ]);
    expect(client.receive(bytes(`${ON}# T\n`))).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "# T", ranges: [] },
    ]);
  });
  it("lets the next line replace a plain GA or EOR prompt, as with the option off", () => {
    for (const mark of [GA, EOR]) {
      const stream = bytes("> ", IAC, mark, "\r\nBob says hi\r\n");
      const plain = new TelnetClient(options).receive(stream);
      expect(plain).toEqual([
        { kind: "prompt", runs: [{ text: "> " }], replaces: false },
        { kind: "prompt-end" },
        { kind: "line", runs: [{ text: "> " }], replaces: true },
        { kind: "line", runs: [{ text: "Bob says hi" }], replaces: false },
      ]);
      expect(markdown().receive(stream)).toEqual(plain);
    }
  });
  it("opens the message at once when an on sequence follows a plain GA prompt in the same chunk", () => {
    expect(markdown().receive(bytes("> ", IAC, GA, `${ON}# T\n`))).toEqual([
      { kind: "prompt", runs: [{ text: "> " }], replaces: false },
      { kind: "prompt-end" },
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "# T", ranges: [] },
    ]);
  });
  it("ends a plain prompt at GA when an on sequence waits in it", () => {
    expect(markdown().receive(bytes(`> ${ON}`, IAC, GA, "# T\n"))).toEqual([
      { kind: "prompt", runs: [{ text: "> " }], replaces: false },
      { kind: "markdown-open", message: 0 },
      { kind: "prompt-end" },
      { kind: "markdown-line", message: 0, text: "# T", ranges: [] },
    ]);
  });
  it("starts a new line on GA even when the quiet wait already showed the prompt", () => {
    const client = markdown();
    client.receive(bytes("> "));
    expect(client.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
    expect(client.receive(bytes(IAC, GA))).toEqual([{ kind: "prompt-end" }]);
    expect(client.receive(bytes(`${ON}# T\n`))).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "# T", ranges: [] },
    ]);
  });
  it("applies an on sequence waiting in a plain prompt once input is sent", () => {
    const client = markdown();
    expect(client.receive(bytes(`> ${ON}`))).toEqual([]);
    expect(client.sendLine("look")).toEqual([
      { kind: "prompt", runs: [{ text: "> " }], replaces: false },
      { kind: "markdown-open", message: 0 },
      { kind: "send", bytes: bytes("look\r\n") },
    ]);
    expect(client.receive(bytes("*a*\n"))).toEqual([{ kind: "markdown-line", message: 0, text: "*a*", ranges: [] }]);
  });
  it("keeps project 1's prompts when the option is off", () => {
    const client = new TelnetClient(options);
    expect(client.receive(bytes(`> ${ON}`, IAC, GA))).toEqual([
      { kind: "prompt", runs: [{ text: "> " }], replaces: false },
      { kind: "prompt-end" },
    ]);
    expect(client.receive(bytes("x\n"))).toEqual([{ kind: "line", runs: [{ text: "> x" }], replaces: true }]);
  });
  it("gives the same events however the stream is split", () => {
    const stream = bytes(
      `a\n\x1b]67;1;id=j:mark=busy\x1b\\# Tïtle \x1b[31m**x**\x1b[0m\n- [ ] one\n\x1b]67;0\n> `,
      IAC, GA,
      `\x1b]67;2;id=j:check=1\x1b\\\x1b]67;0\x1b\\é\n`,
    );
    const whole = markdown().receive(stream);
    expect(whole).toEqual([
      { kind: "line", runs: [{ text: "a" }], replaces: false },
      { kind: "markdown-open", message: 0, name: "j", mark: "busy" },
      {
        kind: "markdown-line",
        message: 0,
        text: "# Tïtle **x**",
        ranges: [{ start: 8, length: 5, style: { fg: { kind: "palette", index: 1 } } }],
      },
      { kind: "markdown-line", message: 0, text: "- [ ] one", ranges: [] },
      { kind: "markdown-line", message: 0, text: "", ranges: [] },
      { kind: "prompt", runs: [{ text: "> " }], replaces: false },
      { kind: "prompt-end" },
      { kind: "markdown-change", message: 0, check: 1 },
      { kind: "markdown-close", message: 0 },
      { kind: "line", runs: [{ text: "é" }], replaces: false },
    ]);
    for (let cut = 1; cut < stream.length; cut++) {
      const client = markdown();
      expect([...client.receive(stream.slice(0, cut)), ...client.receive(stream.slice(cut))], `cut at ${cut}`).toEqual(whole);
    }
  });
  it("shows every line of an unclosed message as plain once Markdown is off", () => {
    expect(markdown().receive(bytes(`${ON}\`\`\`\ncode\n${OFF}plain\n`))).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "```", ranges: [] },
      { kind: "markdown-line", message: 0, text: "code", ranges: [] },
      { kind: "markdown-close", message: 0 },
      { kind: "line", runs: [{ text: "plain" }], replaces: false },
    ]);
  });
  it("keeps the tabs of a Markdown line and expands those of a plain line", () => {
    expect(markdown().receive(bytes(`${ON}1234. parent\n\t- child\n${OFF}a\tb\n`))).toEqual([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "1234. parent", ranges: [] },
      { kind: "markdown-line", message: 0, text: "\t- child", ranges: [] },
      { kind: "markdown-close", message: 0 },
      { kind: "line", runs: [{ text: "a       b" }], replaces: false },
    ]);
  });
  it("expands the tabs of a plain line that an on sequence waits in", () => {
    expect(markdown().receive(bytes(`a${ON}\tb\n`))).toEqual([
      { kind: "line", runs: [{ text: "a       b" }], replaces: false },
      { kind: "markdown-open", message: 0 },
    ]);
  });
  it("expands the tabs of a prompt shown on a Markdown line", () => {
    const client = markdown();
    client.receive(bytes(`${ON}>\tx`));
    expect(client.quiet()).toEqual([{ kind: "prompt", runs: [{ text: ">       x" }], replaces: false }]);
  });
  it("expands a tab that starts a new line past the length limit", () => {
    const events = markdown().receive(bytes(`${ON}${"x".repeat(8192)}\tb\n`));
    expect(events.at(-1)).toEqual({ kind: "markdown-line", message: 0, text: "        b", ranges: [] });
  });

  it("gives a prompt-end event after the events of the prompt, for GA and for EOR", () => {
    for (const end of [GA, EOR]) {
      const client = make();
      expect(client.receive(bytes("HP> ", IAC, end))).toEqual([
        { kind: "prompt", runs: [{ text: "HP> " }], replaces: false },
        { kind: "prompt-end" },
      ]);
    }
  });
  describe("links", () => {
    const linked = () =>
      new TelnetClient({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: true, cols: 80, rows: 24,
        links: ["OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND", "OSC_HYPERLINKS_PRESETS", "OSC_HYPERLINKS_TOOLTIP"] });
    const link = "\x1b]8;;send:look\x1b\\go\x1b]8;;\x1b\\";
    it("sends INFO when links go off, and a link after it has no key", () => {
      const client = linked();
      client.receive(bytes(IAC, DO, 39));
      client.receive(bytes(IAC, SB, 39, 1, 3, "OSC_HYPERLINKS", IAC, SE));
      expect(sent(client.setLinks(false))).toEqual([...bytes(IAC, SB, 39, 2, 3, "OSC_HYPERLINKS", 1, "0", IAC, SE)]);
      const events = client.receive(bytes(link + "\n"));
      expect(events.filter((e) => e.kind === "link")).toEqual([]);
    });
    it("gives a link event for a link before links are turned off", () => {
      const events = linked().receive(bytes(link + "\n"));
      expect(events.filter((e) => e.kind === "link")).toHaveLength(1);
    });
    it("gives the same events for a stream whole and split at every byte", () => {
      const config = encodeURIComponent(JSON.stringify({ tooltip: "Look \u00e9" }));
      const stream = bytes(
        "\x1b]8;;preset:hot?config=", config, "\x1b\\\x1b]8;;send:look?preset=hot&config=", config, "\x1b\\",
        "\x1b[31mcaf\u00e9\x1b[0m\x1b]8;;\x1b\\\r\nHP> ", IAC, GA,
      );
      const whole = linked().receive(stream);
      const record = { action: { kind: "send", command: "look" }, config: { tooltip: "Look \u00e9" } };
      expect(whole.filter((e) => e.kind === "link")).toMatchObject([{ key: "l1", record }]);
      expect(whole.filter((e) => e.kind === "line")).toMatchObject([
        { links: { l1: record }, runs: [{ text: "caf\u00e9", style: { link: "l1", fg: { kind: "palette", index: 1 } } }] },
      ]);
      expect(whole.at(-1)).toEqual({ kind: "prompt-end" });
      const split = linked();
      const parts = Array.from(stream, (_, i) => split.receive(stream.subarray(i, i + 1))).flat();
      expect(parts).toEqual(whole);
    });
  });
});
