import { describe, it, expect } from "vitest";
import type { TextStyle } from "@muddown/shared";
import { parseInline } from "../src/index.js";

// Each case is one of the standard's `color` vectors, its escape sequences taken out by hand and written as ranges.
describe("parseInline with style ranges", () => {
  const red: TextStyle = { fg: { kind: "palette", index: 1 } };
  const green: TextStyle = { fg: { kind: "palette", index: 2 } };
  const yellow: TextStyle = { fg: { kind: "palette", index: 3 } };
  const underline: TextStyle = { underline: true };

  it("color-around-marker: a color sequence before a marker does not hide the marker", () => {
    expect(parseInline("**red bold** plain", [{ start: 0, length: 12, style: red }])).toEqual({
      text: "red bold plain",
      spans: [{ start: 0, length: 8, bold: true, style: red }],
    });
  });

  it("color-between-stars: a sequence between the two stars of a marker does not split it", () => {
    expect(parseInline("**red**", [{ start: 1, length: 6, style: red }])).toEqual({
      text: "red",
      spans: [{ start: 0, length: 3, bold: true, style: red }],
    });
  });

  it("color-bold-keeps-color: Markdown bold leaves the color as it was", () => {
    expect(parseInline("yellow **bold** yellow", [{ start: 0, length: 22, style: yellow }])).toEqual({
      text: "yellow bold yellow",
      spans: [
        { start: 0, length: 7, style: yellow },
        { start: 7, length: 4, bold: true, style: yellow },
        { start: 11, length: 7, style: yellow },
      ],
    });
  });

  it("color-in-code-span: color works inside a code span", () => {
    expect(parseInline("`a b`", [{ start: 3, length: 1, style: green }])).toEqual({
      text: "a b",
      spans: [
        { start: 0, length: 2, code: true },
        { start: 2, length: 1, code: true, style: green },
      ],
    });
  });

  it("color-underline-over-bold-italic: SGR underline combines with Markdown bold italic", () => {
    expect(parseInline("***text***", [{ start: 0, length: 10, style: underline }])).toEqual({
      text: "text",
      spans: [{ start: 0, length: 4, bold: true, italic: true, style: underline }],
    });
  });

  it("a range that covers no content character produces no span", () => {
    expect(parseInline("**bold**", [{ start: 0, length: 2, style: red }])).toEqual({
      text: "bold",
      spans: [{ start: 0, length: 4, bold: true }],
    });
  });

  it("a range over an astral character counts two UTF-16 units", () => {
    expect(parseInline("*\u{1F409}* x", [{ start: 1, length: 2, style: red }])).toEqual({
      text: "\u{1F409} x",
      spans: [{ start: 0, length: 2, italic: true, style: red }],
    });
  });

  it("color-osc8-covers-markdown-link: where an OSC 8 link touches a Markdown link's text, no Markdown link is made", () => {
    expect(parseInline("[a b c](send:y)", [{ start: 3, length: 1, style: { link: "send:x" } }])).toEqual({
      text: "[a b c](send:y)",
      spans: [{ start: 3, length: 1, style: { link: "send:x" } }],
    });
  });
});

describe("parseInline on lines that scan far for a link's destination", () => {
  for (const text of ["[](".repeat(2730), "[](x".repeat(2047) + " y", "[".repeat(2730) + "](".repeat(2730), "[".repeat(4096) + "]".repeat(4096)]) {
    it(`shows ${JSON.stringify(text.slice(0, 8))}… (${text.length} characters) as typed`, () => {
      expect(parseInline(text)).toEqual({ text, spans: [] });
    });
  }

  it("makes a link whose destination starts inside a destination that never closed", () => {
    expect(parseInline("[[x](((](b)")).toEqual({ text: "[x](((", spans: [{ start: 0, length: 6, link: { destination: "b" } }] });
  });

  it("reads a destination's parentheses, escapes and title", () => {
    expect(parseInline('[a](x(y) "t")')).toEqual({ text: "a", spans: [{ start: 0, length: 1, link: { destination: "x(y)", title: "t" } }] });
    expect(parseInline("[a](x\\)y)")).toEqual({ text: "a", spans: [{ start: 0, length: 1, link: { destination: "x)y" } }] });
    expect(parseInline("[a](\\()")).toEqual({ text: "a", spans: [{ start: 0, length: 1, link: { destination: "(" } }] });
    expect(parseInline('[a](x( "t")')).toEqual({ text: '[a](x( "t")', spans: [] });
    expect(parseInline("[a](b(c) d)")).toEqual({ text: "[a](b(c) d)", spans: [] });
  });
});

describe("parseInline on a bare address after a [", () => {
  it("links an address after a [ that never closes", () => {
    expect(parseInline("[notice https://example.com")).toEqual({
      text: "[notice https://example.com",
      spans: [{ start: 8, length: 19, link: { destination: "https://example.com" } }],
    });
    expect(parseInline("a [ b http://a.com")).toEqual({
      text: "a [ b http://a.com",
      spans: [{ start: 6, length: 12, link: { destination: "http://a.com" } }],
    });
  });

  it("ends the address before a ] that closes the bracket", () => {
    expect(parseInline("[see http://a.com] more")).toEqual({
      text: "[see http://a.com] more",
      spans: [{ start: 5, length: 12, link: { destination: "http://a.com" } }],
    });
    expect(parseInline("[http://example.com]")).toEqual({
      text: "[http://example.com]",
      spans: [{ start: 1, length: 18, link: { destination: "http://example.com" } }],
    });
  });

  it("keeps trimming trailing punctuation before the ]", () => {
    expect(parseInline("[see http://a.com.]")).toEqual({
      text: "[see http://a.com.]",
      spans: [{ start: 5, length: 12, link: { destination: "http://a.com" } }],
    });
  });

  it("ends the address before a nested [, so its ] closes the nested bracket", () => {
    expect(parseInline("[a http://x.com/[b] c](cmd:d)")).toEqual({
      text: "a http://x.com/[b] c",
      spans: [{ start: 0, length: 20, link: { destination: "cmd:d" } }],
    });
    expect(parseInline("[see http://a.com/[x](cmd:y)")).toEqual({
      text: "[see http://a.com/x",
      spans: [
        { start: 5, length: 13, link: { destination: "http://a.com/" } },
        { start: 18, length: 1, link: { destination: "cmd:y" } },
      ],
    });
  });

  it("lets the Markdown link win when the bracket becomes one", () => {
    expect(parseInline("[see http://a.com](cmd:x)")).toEqual({
      text: "see http://a.com",
      spans: [{ start: 0, length: 16, link: { destination: "cmd:x" } }],
    });
  });
});
