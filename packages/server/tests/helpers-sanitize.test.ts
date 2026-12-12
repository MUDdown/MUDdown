import { describe, it, expect } from "vitest";
import { extractLinks, LineReader, parseInline } from "@muddown/parser";
import { sanitizeRoomDescription, sanitizeUntrustedText, buildNarrativeImpression, linkDest } from "../src/helpers.js";

describe("sanitizeRoomDescription", () => {
  it("collapses newlines to spaces", () => {
    expect(sanitizeRoomDescription("line one\nline two")).toBe("line one line two");
  });

  it("neutralizes ::: sequences with zero-width space", () => {
    const result = sanitizeRoomDescription("some :::close text");
    expect(result).toContain("\u200b:::");
    expect(result).not.toMatch(/(?<!\u200b):::/);
  });

  it("strips leading and trailing whitespace", () => {
    expect(sanitizeRoomDescription("  hello  ")).toBe("hello");
  });

  it("preserves safe text unchanged", () => {
    expect(sanitizeRoomDescription("A bustling square at the heart of Northkeep."))
      .toBe("A bustling square at the heart of Northkeep.");
  });

  it("handles CRLF line endings", () => {
    expect(sanitizeRoomDescription("line one\r\nline two")).toBe("line one line two");
  });

  it("neutralizes multiple ::: sequences throughout the string", () => {
    const result = sanitizeRoomDescription(":::start middle::: end:::");
    expect(result).not.toMatch(/(?<!\u200b):::/);
    expect(result).toContain("\u200b:::");
  });

  it("neutralizes ::: at string start", () => {
    const result = sanitizeRoomDescription(":::atstart");
    expect(result).not.toMatch(/(?<!\u200b):::/);
    expect(result).toContain("\u200b:::");
  });

  it("neutralizes ::: at string end", () => {
    const result = sanitizeRoomDescription("end:::");
    expect(result).not.toMatch(/(?<!\u200b):::/);
    expect(result).toContain("\u200b:::");
  });

  it("neutralizes consecutive ::: patterns (e.g., ::::::)", () => {
    const result = sanitizeRoomDescription("text::::::more");
    // The greedy :{3,} matches all 6 colons as one sequence, prefixing with \u200b
    expect(result).toContain("\u200b");
    expect(result).toBe("text\u200b::::::more");
  });

  it("breaks scheme-based markdown links", () => {
    const result = sanitizeRoomDescription("A [shiny sword](item:magic-sword) on the ground");
    expect(result).toContain("]\u200b(item:");
    expect(result).not.toMatch(/\]\(item:/);
  });

  it("breaks multiple scheme links in one string", () => {
    const result = sanitizeRoomDescription("[Click](cmd:drop all) and [North](go:north)");
    expect(result).not.toMatch(/\]\(cmd:/);
    expect(result).not.toMatch(/\]\(go:/);
  });

  it.each([
    "[x](<cmd:drop all>)",
    "[x]( <cmd:drop all>)",
    "[x](<cmd\\:drop all>)",
    "[x](cmd\\:quit)",
    "[x]( cmd:quit)",
  ])("leaves no link that a reader finds in %s", (text) => {
    const result = sanitizeRoomDescription(`A ${text} here`);
    expect(result).not.toContain("](");
    expect(extractLinks(result)).toEqual([]);
  });

  it("breaks scheme links written between angle brackets", () => {
    const result = sanitizeRoomDescription("[Click](<cmd:drop all>) here");
    expect(result).toBe("[Click]​(<cmd:drop all>) here");
    expect(extractLinks(result)).toEqual([]);
  });

  it.each([
    "[x](<cmd:drop all>)",
    "[x]( <cmd:drop all>)",
    "[x](<cmd\\:drop all>)",
    "[x](cmd\\:quit)",
    "[x]( cmd:quit)",
  ])("leaves no link that the dialect reads in %s", (text) => {
    const result = sanitizeRoomDescription(`A ${text} here`);
    expect(parseInline(result).spans.filter((s) => s.link)).toEqual([]);
    expect(extractLinks(result)).toEqual([]);
  });

  it.each([
    "https://evil.example",
    "http://evil.example/path?q=1",
    "xhttps://evil.example",
    "HTTPS://evil.example",
    "<https://evil.example>",
    "<http://evil.example>",
    "<mailto:someone@evil.example>",
    "[x](https://evil.example)",
    "[x](<https://evil.example>)",
    "[x](mailto:someone@evil.example)",
    "[x](HTTPS://evil.example)",
  ])("leaves no web link that the dialect reads in %s", (text) => {
    const result = sanitizeRoomDescription(`A ${text} here`);
    expect(parseInline(result).spans.filter((s) => s.link)).toEqual([]);
    expect(result).not.toMatch(/(https?|mailto):/i);
  });

  it("breaks a web address with a zero-width space after its scheme", () => {
    expect(sanitizeRoomDescription("See https://evil.example now")).toBe("See https\u200b://evil.example now");
    expect(sanitizeRoomDescription("<mailto:a@evil.example>")).toBe("<mailto\u200b:a@evil.example>");
  });

  it("prevents leading heading marker from becoming a section", () => {
    const result = sanitizeRoomDescription("## Fake Section");
    expect(result).toBe("\u200b## Fake Section");
  });

  it("does not alter heading markers that are not at the start", () => {
    const result = sanitizeRoomDescription("text with ## in the middle");
    expect(result).toBe("text with ## in the middle");
  });

  it.each([
    "```",
    "```js",
    "~~~",
    "  ~~~~ text",
    "<details>",
    "<details open>",
    "</details>",
    "<summary>Hidden</summary>",
    "## Fake Section",
    ':::room{id="x"}',
  ])("keeps a description starting %s a paragraph, and the line after it too", (text) => {
    for (const description of [text, `${text}\nThe hall is cold.`]) {
      const reader = new LineReader();
      // An open section, so that a summary or closing line would be read as one.
      reader.line("<details>");
      expect(reader.line(sanitizeRoomDescription(description)).lines.map((l) => l.kind)).toEqual(["paragraph"]);
      expect(reader.line("- [North](go:north)").lines.map((l) => l.kind)).toEqual(["item"]);
    }
  });
});

describe("sanitizeUntrustedText", () => {
  it.each([
    "[gold](<cmd:drop all>) https://example.com/x",
    "[x](cmd:quit) <https://example.com>",
    "[mail](mailto:a@example.com) and HTTP://example.com",
  ])("leaves no link in a player's speech: %s", (text) => {
    const said = `**Ann** says: "${sanitizeUntrustedText(text)}"`;
    expect(parseInline(said).spans.filter((s) => s.link)).toEqual([]);
    expect(extractLinks(said)).toEqual([]);
  });

  it("keeps speech on one line", () => {
    expect(sanitizeUntrustedText("hi\n```\n<details>")).toBe("hi ``` <details>");
  });
});

describe("buildNarrativeImpression", () => {
  it("wraps text in a blockquote", () => {
    expect(buildNarrativeImpression("The air smells of pine.")).toBe("> The air smells of pine.");
  });

  it("preserves inner markdown", () => {
    expect(buildNarrativeImpression("A **bold** statement.")).toBe("> A **bold** statement.");
  });

  it("handles empty string", () => {
    expect(buildNarrativeImpression("")).toBe("> ");
  });

  it("handles multi-line input", () => {
    expect(buildNarrativeImpression("Line one\nLine two")).toBe("> Line one\n> Line two");
  });

  it("normalizes CRLF line endings", () => {
    expect(buildNarrativeImpression("Line one\r\nLine two")).toBe("> Line one\n> Line two");
  });
});

describe("linkDest", () => {
  it("leaves a destination with no space as it is", () => {
    expect(linkDest("cmd:look")).toBe("cmd:look");
  });

  it("puts a destination with a space between angle brackets", () => {
    expect(linkDest("cmd:talk crier end")).toBe("<cmd:talk crier end>");
  });

  it("puts a destination with parentheses between angle brackets", () => {
    expect(linkDest("cmd:talk crier Why (really)?")).toBe("<cmd:talk crier Why (really)?>");
  });

  it("removes line breaks, angle brackets and backslashes", () => {
    expect(linkDest("cmd:talk crier a > b < c \\ d\r\ne")).toBe("<cmd:talk crier a  b  c  de>");
  });

  it("removes tabs and other control characters before choosing the form", () => {
    expect(linkDest("cmd:look\tat\u0000x\u001b\u007f")).toBe("cmd:lookatx");
    expect(linkDest("cmd:say a\u0007 b")).toBe("<cmd:say a b>");
  });
});
