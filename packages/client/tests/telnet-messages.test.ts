import { describe, it, expect } from "vitest";
import type { SessionMessage } from "@muddown/shared";
import { GA, IAC, TelnetClient } from "@muddown/telnet";
import type { ClientEvent } from "@muddown/telnet";
import { TelnetMessageBuilder } from "../src/telnet-messages.js";

const ON = "\x1b]67;1\x1b\\";
const OFF = "\x1b]67;0\x1b\\";
const options = { clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: false, cols: 80, rows: 24 };
const utf8 = new TextEncoder();

type Batch = string | number[];
const bytes = (...parts: (number | string)[]): number[] =>
  parts.flatMap((p) => (typeof p === "number" ? [p] : [...utf8.encode(p)]));

function counter(): () => string {
  let n = 0;
  return () => `m${++n}`;
}

/** Feeds each batch as one `receive`, then passes its events through `event` and `flush`. */
function run(markdown: boolean, batches: Batch[]): SessionMessage[] {
  const builder = new TelnetMessageBuilder(counter(), () => "T");
  const client = new TelnetClient({ ...options, markdown });
  const out: SessionMessage[] = [];
  for (const batch of batches) {
    const chunk = typeof batch === "string" ? utf8.encode(batch) : Uint8Array.from(batch);
    for (const event of client.receive(chunk)) out.push(...builder.event(event));
    out.push(...builder.flush());
  }
  return out;
}

const messages = (...batches: Batch[]) => run(true, batches);

/** Passes events straight to a builder, flushing at the end. */
function direct(events: ClientEvent[]): SessionMessage[] {
  const builder = new TelnetMessageBuilder(counter(), () => "T");
  const out: SessionMessage[] = [];
  for (const event of events) out.push(...builder.event(event));
  out.push(...builder.flush());
  return out;
}

describe("TelnetMessageBuilder", () => {
  it("makes one narrative message of lines that arrive together", () => {
    expect(messages(`${ON}# Shop\n\x1b[31mred\x1b[0m\n${OFF}`)).toMatchObject([
      { id: "m1", type: "narrative", muddown: "# Shop\nred", meta: { styles: [[], [{ start: 0, length: 3 }]] } },
    ]);
  });

  it("continues a message whose lines arrive later", () => {
    const out = messages(`\x1b]67;1;mark=busy:grid=all\x1b\\| a |\n`, `|---|\n| 1 |\n${OFF}`);
    expect(out).toMatchObject([{ id: "m1", meta: { mark: "busy", table: { grid: "all" } } }, { id: "m2", muddown: "|---|\n| 1 |", meta: { continues: "m1" } }]);
    expect(out[1].meta).not.toHaveProperty("mark");
  });

  it("puts a prompt between two parts as a terminal message", () => {
    expect(messages(bytes(`${ON}- a\n> `, IAC, GA, `  more\n${OFF}`))).toEqual([
      { v: 1, id: "m1", type: "narrative", timestamp: "T", muddown: "- a" },
      {
        v: 1,
        id: "m2",
        type: "terminal",
        timestamp: "T",
        muddown: "```\n> \n```",
        meta: { terminal: { lines: [[{ text: "> " }]], prompt: true } },
      },
      { v: 1, id: "m3", type: "narrative", timestamp: "T", muddown: "  more", meta: { continues: "m1" } },
    ]);
  });

  it("emits an update after the lines that came before it", () => {
    const out = messages(`\x1b]67;1;id=c\x1b\\- [ ] feed\n\x1b]67;2;id=c:check=2\x1b\\- [ ] water\n\x1b]67;2;id=c:check=1:mark=ok\x1b\\${OFF}`);
    expect(out.map((m) => m.type)).toEqual(["narrative", "update", "narrative", "update"]);
    expect(out[1]).toMatchObject({ muddown: "", meta: { update: { target: "m1", check: [2] } } });
    expect(out[3]).toMatchObject({ meta: { update: { target: "m1", check: [1], mark: "ok" } } });
  });

  it("lets a change before the first line set the mark the message arrives with", () => {
    expect(messages(`\x1b]67;1;id=a:mark=busy\x1b\\\x1b]67;2;id=a:mark=ok:check=1\x1b\\# Done\n${OFF}`)).toEqual([
      { v: 1, id: "m1", type: "narrative", timestamp: "T", muddown: "# Done", meta: { mark: "ok" } },
    ]);
    expect(messages(`\x1b]67;1;id=a:mark=busy\x1b\\\x1b]67;2;id=a:mark=none\x1b\\x\n${OFF}`)).toEqual([
      { v: 1, id: "m1", type: "narrative", timestamp: "T", muddown: "x" },
    ]);
  });

  it("emits nothing for a message with no lines, and drops a change for it", () => {
    expect(messages(`\x1b]67;1;id=e:mark=busy\x1b\\${OFF}`, `\x1b]67;2;id=e:mark=ok:check=1\x1b\\`)).toEqual([]);
    expect(messages(`\x1b]67;1;id=e\x1b\\${OFF}\x1b]67;2;id=e:mark=ok\x1b\\plain\n`)).toEqual([
      {
        v: 1,
        id: "m1",
        type: "terminal",
        timestamp: "T",
        muddown: "```\nplain\n```",
        meta: { terminal: { lines: [[{ text: "plain" }]] } },
      },
    ]);
  });

  it("leaves styles out when no line has a range", () => {
    expect(messages(`${ON}a\nb\n${OFF}`)).toEqual([{ v: 1, id: "m1", type: "narrative", timestamp: "T", muddown: "a\nb" }]);
  });

  it("never puts more than 200 lines in a message", () => {
    const lines = Array.from({ length: 450 }, (_, i) => (i === 200 ? `\x1b[32m${i}\x1b[0m\n` : `${i}\n`)).join("");
    const out = messages(`\x1b]67;1;mark=info\x1b\\${lines}${OFF}`);
    expect(out.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(out.map((m) => m.type)).toEqual(["narrative", "narrative", "narrative"]);
    expect(out.map((m) => m.muddown.split("\n").length)).toEqual([200, 200, 50]);
    expect(out[0].muddown.split("\n")[0]).toBe("0");
    expect(out[1].muddown.split("\n")[0]).toBe("200");
    expect(out[2].muddown.split("\n")[49]).toBe("449");
    expect(out[0].meta).toEqual({ mark: "info" });
    expect(out[1].meta).toEqual({
      continues: "m1",
      styles: [[{ start: 0, length: 3, style: { fg: { kind: "palette", index: 2 } } }], ...Array.from({ length: 199 }, () => [])],
    });
    expect(out[2].meta).toEqual({ continues: "m1" });
  });

  it("builds terminal messages exactly as before", () => {
    expect(run(false, ["a\r\nb\r\n", bytes("Choice [1]: ", IAC, GA), "more\r\n"])).toEqual([
      {
        v: 1,
        id: "m1",
        type: "terminal",
        timestamp: "T",
        muddown: "```\na\nb\n```",
        meta: { terminal: { lines: [[{ text: "a" }], [{ text: "b" }]] } },
      },
      {
        v: 1,
        id: "m2",
        type: "terminal",
        timestamp: "T",
        muddown: "```\nChoice [1]: \n```",
        meta: { terminal: { lines: [[{ text: "Choice [1]: " }]], prompt: true } },
      },
      {
        v: 1,
        id: "m3",
        type: "terminal",
        timestamp: "T",
        muddown: "```\nChoice [1]: more\n```",
        meta: { terminal: { lines: [[{ text: "Choice [1]: more" }]], replaces: "m2" } },
      },
    ]);
  });

  it("splits more than 200 plain lines", () => {
    const out = run(false, [Array.from({ length: 450 }, (_, i) => `line ${i}\r\n`).join("")]);
    expect(out.map((m) => (m.type === "terminal" ? m.meta.terminal.lines.length : 0))).toEqual([200, 200, 50]);
  });

  it("does not let a line replace a prompt once input is sent", () => {
    const builder = new TelnetMessageBuilder(counter(), () => "T");
    expect(builder.event({ kind: "prompt", runs: [{ text: "Name: " }], replaces: false })).toMatchObject([{ id: "m1" }]);
    builder.inputSent();
    expect(builder.event({ kind: "line", runs: [{ text: "Name: hero" }], replaces: true })).toEqual([]);
    expect(builder.flush()).toEqual([
      {
        v: 1,
        id: "m2",
        type: "terminal",
        timestamp: "T",
        muddown: "```\nName: hero\n```",
        meta: { terminal: { lines: [[{ text: "Name: hero" }]] } },
      },
    ]);
  });

  it("keeps plain and Markdown lines in the order they arrive", () => {
    const out = messages(`plain\n${ON}*a*\n${OFF}after\n`);
    expect(out.map((m) => [m.type, m.muddown])).toEqual([
      ["terminal", "```\nplain\n```"],
      ["narrative", "*a*"],
      ["terminal", "```\nafter\n```"],
    ]);
  });

  it("removes a mark with none once the message is shown", () => {
    expect(messages(`\x1b]67;1;id=b:mark=busy\x1b\\x\n${OFF}`, `\x1b]67;2;id=b:mark=none\x1b\\`)).toEqual([
      { v: 1, id: "m1", type: "narrative", timestamp: "T", muddown: "x", meta: { mark: "busy" } },
      { v: 1, id: "m2", type: "update", timestamp: "T", muddown: "", meta: { update: { target: "m1", mark: "none" } } },
    ]);
  });

  it("sends a check and an uncheck as one-element arrays", () => {
    const out = messages(`\x1b]67;1;id=t\x1b\\- [x] a\n- [ ] b\n${OFF}`, `\x1b]67;2;id=t:check=2:uncheck=1\x1b\\`);
    expect(out[1]).toEqual({
      v: 1,
      id: "m2",
      type: "update",
      timestamp: "T",
      muddown: "",
      meta: { update: { target: "m1", check: [2], uncheck: [1] } },
    });
  });

  it("keeps a named message when its name is reused by many others", () => {
    const reused = Array.from({ length: 64 }, () => "\x1b]67;1;id=a\x1b\\a\n").join("");
    const out = messages(`\x1b]67;1;id=x\x1b\\x\n${reused}${OFF}`, `\x1b]67;2;id=x:mark=ok\x1b\\`);
    expect(out).toHaveLength(66);
    expect(out[65]).toEqual({
      v: 1,
      id: "m66",
      type: "update",
      timestamp: "T",
      muddown: "",
      meta: { update: { target: "m1", mark: "ok" } },
    });
  });

  it("forgets the oldest of more than 64 named messages", () => {
    const events: ClientEvent[] = [];
    for (let i = 0; i <= 64; i++) {
      events.push(
        { kind: "markdown-open", message: i, name: `n${i}` },
        { kind: "markdown-line", message: i, text: `t${i}`, ranges: [] },
        { kind: "markdown-close", message: i },
      );
    }
    events.push({ kind: "markdown-change", message: 0, mark: "ok" }, { kind: "markdown-change", message: 1, mark: "ok" });
    const out = direct(events);
    expect(out).toHaveLength(66);
    expect(out[65]).toEqual({
      v: 1,
      id: "m66",
      type: "update",
      timestamp: "T",
      muddown: "",
      meta: { update: { target: "m2", mark: "ok" } },
    });
  });

  it("forgets an unnamed message once it closes", () => {
    const out = direct([
      { kind: "markdown-open", message: 0 },
      { kind: "markdown-line", message: 0, text: "a", ranges: [] },
      { kind: "markdown-close", message: 0 },
      { kind: "markdown-change", message: 0, mark: "ok" },
    ]);
    expect(out).toEqual([{ v: 1, id: "m1", type: "narrative", timestamp: "T", muddown: "a" }]);
  });

  it("emits nothing for a bell or an OSC, and holds lines across them", () => {
    const builder = new TelnetMessageBuilder(counter(), () => "T");
    expect(builder.event({ kind: "line", runs: [{ text: "a" }], replaces: false })).toEqual([]);
    expect(builder.event({ kind: "bell" })).toEqual([]);
    expect(builder.event({ kind: "osc", code: 8, data: ";;x", lineStart: true })).toEqual([]);
    expect(builder.event({ kind: "line", runs: [{ text: "b" }], replaces: false })).toEqual([]);
    expect(builder.flush()).toMatchObject([{ id: "m1", meta: { terminal: { lines: [[{ text: "a" }], [{ text: "b" }]] } } }]);
  });

  describe("link tables", () => {
    const rec = (command: string) => ({ action: { kind: "send" as const, command } });
    it("puts the records of the keys its runs hold on a terminal message", () => {
      const out = direct([
        { kind: "line", runs: [{ text: "a", style: { link: "l1" } }], replaces: false, links: { l1: rec("a") } },
        { kind: "line", runs: [{ text: "b", style: { link: "l2" } }], replaces: false, links: { l2: rec("b"), l9: rec("z") } },
      ]);
      expect(out).toMatchObject([{ meta: { terminal: { links: { l1: rec("a"), l2: rec("b") } } } }]);
      expect(Object.keys((out[0] as { meta: { terminal: { links: object } } }).meta.terminal.links)).toEqual(["l1", "l2"]);
    });
    it("leaves links out of a terminal message with no record", () => {
      const out = direct([{ kind: "line", runs: [{ text: "a", style: { link: "l1" } }], replaces: false }]);
      expect(Object.keys((out[0] as { meta: { terminal: object } }).meta.terminal)).toEqual(["lines"]);
    });
    it("carries a prompt's records", () => {
      const out = direct([{ kind: "prompt", runs: [{ text: "a", style: { link: "l1" } }], replaces: false, links: { l1: rec("a") } }]);
      expect(out).toMatchObject([{ meta: { terminal: { prompt: true, links: { l1: rec("a") } } } }]);
    });
    it("carries meta.links for the OSC 8 keys of a Markdown message, and presets", () => {
      const presets = { p: { tooltip: "t" } };
      const out = direct([
        { kind: "markdown-open", message: 0 },
        { kind: "markdown-line", message: 0, text: "ab", ranges: [{ start: 0, length: 1, style: { link: "l1" } }], links: { l1: rec("a"), l2: rec("b") }, presets },
        { kind: "markdown-line", message: 0, text: "c", ranges: [], presets },
      ]);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ meta: { links: { l1: rec("a") }, presets } });
      expect(Object.keys((out[0] as { meta: { links: object } }).meta.links)).toEqual(["l1"]);
    });
    it("leaves links and presets out when there are none", () => {
      const out = direct([
        { kind: "markdown-open", message: 0 },
        { kind: "markdown-line", message: 0, text: "a", ranges: [{ start: 0, length: 1, style: { link: "l1" } }] },
      ]);
      expect(out[0].meta).toEqual({ styles: [[{ start: 0, length: 1, style: { link: "l1" } }]] });
    });
    it("splits a message where the presets change", () => {
      const out = direct([
        { kind: "markdown-open", message: 0 },
        { kind: "markdown-line", message: 0, text: "a", ranges: [], presets: { p: { tooltip: "1" } } },
        { kind: "markdown-line", message: 0, text: "b", ranges: [], presets: { p: { tooltip: "2" } } },
      ]);
      expect(out).toMatchObject([
        { id: "m1", muddown: "a", meta: { presets: { p: { tooltip: "1" } } } },
        { id: "m2", muddown: "b", meta: { continues: "m1", presets: { p: { tooltip: "2" } } } },
      ]);
    });
  });
});
