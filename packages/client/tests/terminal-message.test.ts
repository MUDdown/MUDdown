import { describe, it, expect } from "vitest";
import { buildTerminalMessage, terminalFallback } from "../src/terminal-message.js";

describe("terminalFallback", () => {
  it("fences the text", () => {
    expect(terminalFallback([[{ text: "a" }, { text: "b", style: { bold: true } }], []])).toBe("```\nab\n\n```");
  });
  it("uses a fence longer than any run of backticks in the text", () => {
    expect(terminalFallback([[{ text: "```` [x](cmd:drop all)" }]])).toBe("`````\n```` [x](cmd:drop all)\n`````");
  });
  it("handles a very large number of backtick runs", () => {
    const flood = "` ".repeat(500_000);
    const fenced = terminalFallback([[{ text: flood }, { text: "````" }]]);
    expect(fenced).toBe(`\`\`\`\`\`\n${flood}\`\`\`\`\n\`\`\`\`\``);
  });
});

describe("buildTerminalMessage", () => {
  it("builds the envelope", () => {
    expect(buildTerminalMessage([[{ text: "> " }]], { id: "m2", timestamp: "2026-12-06T00:00:00.000Z", prompt: true, replaces: "m1" })).toEqual({
      v: 1, id: "m2", type: "terminal", timestamp: "2026-12-06T00:00:00.000Z", muddown: "```\n> \n```",
      meta: { terminal: { lines: [[{ text: "> " }]], prompt: true, replaces: "m1" } },
    });
  });
  it("leaves out prompt and replaces when not given", () => {
    const m = buildTerminalMessage([[{ text: "x" }]], { id: "m1", timestamp: "2026-12-06T00:00:00.000Z" });
    expect(Object.keys(m.meta.terminal)).toEqual(["lines"]);
  });
  it("carries only the records of keys its runs hold", () => {
    const rec = { action: { kind: "send" as const, command: "look" } };
    const m = buildTerminalMessage([[{ text: "x", style: { link: "l1" } }]], {
      id: "m1", timestamp: "T", links: [{ l1: rec, l2: rec }],
    });
    expect(m.meta.terminal.links).toEqual({ l1: rec });
  });
});
