import { describe, it, expect } from "vitest";
import { escapeHtml, renderMuddown } from "../src/renderer.js";

describe("escapeHtml", () => {
  it("escapes &, <, >, double quotes, and single quotes", () => {
    expect(escapeHtml('a & b < c > d "e" \'f\'')).toBe(
      "a &amp; b &lt; c &gt; d &quot;e&quot; &#39;f&#39;",
    );
  });

  it("returns empty string unchanged", () => {
    expect(escapeHtml("")).toBe("");
  });

  it("leaves safe text unchanged", () => {
    expect(escapeHtml("hello world")).toBe("hello world");
  });
});

describe("renderMuddown", () => {
  it("strips container fences and reads the dialect", () => {
    expect(renderMuddown(':::room{id="x"}\n# Hall\nA cold room.\n\n## Exits\n- [North](go:north)\n:::')).toBe(
      '<h1 class="md-line">Hall</h1><p class="md-line">A cold room.</p><div class="md-line md-blank"></div><h2 class="md-line">Exits</h2>' +
      '<ul><li><span class="md-line md-item-text"><a href="#" class="game-link" data-scheme="go" data-target="north">North</a></span></li></ul>');
  });

  it("reads CRLF line ends as it reads LF ones", () => {
    const room = ':::room{id="x"}\n# Hall\n```\ncode\n```\n<details>\n<summary>More</summary>\nHidden.\n</details>\n- [North](go:north)\n:::';
    expect(renderMuddown(room.replace(/\n/g, "\r\n"))).toBe(renderMuddown(room));
  });

  it("draws two lines of text as two paragraphs", () => {
    expect(renderMuddown("one\ntwo")).toBe('<p class="md-line">one</p><p class="md-line">two</p>');
  });

  it("makes a command with a space a link only between angle brackets", () => {
    expect(renderMuddown("[open](<cmd:open chest>)")).toContain('data-target="open chest"');
    expect(renderMuddown("[open](cmd:open chest)")).not.toContain("<a");
  });

  it("keeps the six game schemes, web links and site paths live, and nothing else", () => {
    for (const scheme of ["cmd", "go", "item", "npc", "player", "help"]) {
      expect(renderMuddown(`[x](${scheme}:target)`)).toBe(
        `<p class="md-line"><a href="#" class="game-link" data-scheme="${scheme}" data-target="target">x</a></p>`);
    }
    expect(renderMuddown("[open chest](<cmd:open chest>)")).toBe(
      '<p class="md-line"><a href="#" class="game-link" data-scheme="cmd" data-target="open chest">open chest</a></p>');
    expect(renderMuddown('[site](https://example.com "A title")')).toBe(
      '<p class="md-line"><a href="https://example.com" rel="noopener noreferrer" title="A title">site</a></p>');
    expect(renderMuddown("[site](http://example.com)")).toBe(
      '<p class="md-line"><a href="http://example.com" rel="noopener noreferrer">site</a></p>');
    expect(renderMuddown("[home](/play)")).toBe('<p class="md-line"><a href="/play">home</a></p>');
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "//evil.example", "send:look", "local:"]) {
      expect(renderMuddown(`[x](${bad})`)).toBe('<p class="md-line">x</p>');
    }
  });

  it("keeps a line of code that looks like a container fence", () => {
    expect(renderMuddown(':::room{id="x"}\n```\n:::\n:::room{id="y"}\n```\n:::')).toBe(
      '<pre class="md-code"><div class="md-line md-code-line">:::</div><div class="md-line md-code-line">:::room{id=&quot;y&quot;}</div></pre>');
  });

  it("escapes markup in the text", () => {
    expect(renderMuddown("<script>alert(1)</script>")).toBe('<p class="md-line">&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  });

  it("handles empty input", () => {
    expect(renderMuddown("")).toBe("");
  });
});
