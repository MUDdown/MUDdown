import { describe, it, expect } from "vitest";
import { LineReader } from "@muddown/parser";
import type { MarkdownLine, StyleRange } from "@muddown/shared";
import { MarkdownDrawer, renderMarkdownMessage, stepsToHtml, validMark } from "../src/markdown-html.js";
import type { DrawStep, TelnetLinks } from "../src/markdown-html.js";
import { loadVectors, readerLines } from "../../parser/tests/vectors.js";

const html = (markdown: string, options?: Parameters<typeof renderMarkdownMessage>[1]) => renderMarkdownMessage(markdown, options);

describe("renderMarkdownMessage", () => {
  it("draws each kind of line", () => {
    expect(html("# A\ntext\n\n---")).toBe('<h1 class="md-line">A</h1><p class="md-line">text</p><div class="md-line md-blank"></div><hr class="md-line">');
    expect(html("- a\n  - b\n1. c")).toBe(
      '<ul><li><span class="md-line md-item-text">a</span><ul><li><span class="md-line md-item-text">b</span></li></ul></li></ul>' +
      '<ol><li value="1"><span class="md-line md-item-text">c</span></li></ol>');
    expect(html("> q\n> > r")).toBe('<blockquote><p class="md-line">q</p><blockquote><p class="md-line">r</p></blockquote></blockquote>');
    expect(html("```js\n a\n\n```")).toBe('<pre class="md-code" data-language="js"><div class="md-line md-code-line"> a</div><div class="md-line md-code-line"><br></div></pre>');
  });
  it("draws a table with its header, alignment and hints", () => {
    expect(html("| a | b |\n|---|--:|\n| 1 | 2 |", { table: { grid: "rows", stripes: "rows", rowHeaders: true } })).toBe(
      '<table class="md-table" data-grid="rows" data-stripes="rows"><thead><tr class="md-line"><th scope="col">a</th><th scope="col" class="md-right">b</th></tr></thead>' +
      '<tbody><tr class="md-line"><th scope="row">1</th><td class="md-right">2</td></tr></tbody></table>');
  });
  it("draws no row for a header with no text", () => { expect(html("| | |\n|---|---|\n| x | y |")).not.toContain("<thead>"); });
  it("draws a section, folded unless asked open, with a label when it has no summary", () => {
    expect(html("<details>\n<summary>**3** new</summary>\nhidden\n</details>\nafter")).toBe(
      '<details class="md-section"><summary class="md-line"><strong>3</strong> new</summary><p class="md-line">hidden</p></details><p class="md-line">after</p>');
    expect(html("<details open>\nx\n</details>")).toContain('<details class="md-section" open=""><summary class="md-line">Details</summary>');
  });
  it("numbers tasks through a message and says each state in words", () => {
    const out = html("- [ ] feed\n- [x] sweep");
    expect(out).toContain('<li class="md-task" data-task="1"><span class="md-line md-item-text"><span class="md-box" role="img" data-state="open" aria-label="not done"></span>feed</span></li>');
    expect(out).toContain('data-task="2"');
    expect(out).toContain('data-state="done" aria-label="done"');
  });
  it("draws colour that arrived with a line", () => {
    expect(html("**red**", { styles: [[{ start: 1, length: 6, style: { fg: { kind: "palette", index: 1 } } }]] })).toBe('<p class="md-line"><strong><span class="fg-1">red</span></strong></p>');
  });
  it("ignores styles whose count differs from the number of lines (spec §6.2.1)", () => {
    const red = [{ start: 0, length: 1, style: { fg: { kind: "palette" as const, index: 1 } } }];
    expect(html("a\nb", { styles: [red] })).toBe('<p class="md-line">a</p><p class="md-line">b</p>');
    expect(html("a\nb", { styles: [red, red] })).toBe('<p class="md-line"><span class="fg-1">a</span></p><p class="md-line"><span class="fg-1">b</span></p>');
  });
  it("makes MUDdown's links live under the muddown policy", () => {
    expect(html("[open chest](<cmd:open chest>)", { links: "muddown" })).toBe('<p class="md-line"><a href="#" class="game-link" data-scheme="cmd" data-target="open chest">open chest</a></p>');
    expect(html('[site](https://example.com "A title")', { links: "muddown" })).toBe('<p class="md-line"><a href="https://example.com" rel="noopener noreferrer" title="A title">site</a></p>');
    expect(html("[home](/play)", { links: "muddown" })).toContain('<a href="/play">');
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "//evil.example", "send:look", "local:"]) expect(html(`[x](${bad})`, { links: "muddown" })).toBe('<p class="md-line">x</p>');
  });
  it("draws only the text of a link with an empty destination", () => {
    expect(html("[x]()", { links: "muddown" })).toBe('<p class="md-line">x</p>');
    expect(html("[x](<>)", { links: "muddown" })).toBe('<p class="md-line">x</p>');
  });
  it("draws only the text of a link a browser could read as another site", () => {
    expect(html("[x](</\\evil.example>)", { links: "muddown" })).toBe('<p class="md-line">x</p>');
  });
  it("draws only the text of a link whose destination holds a control character", () => {
    for (const bad of ["</\t/evil.example>", "<https://a\u0000b>", "<cmd:look\u007f>"]) expect(html(`[x](${bad})`, { links: "muddown" })).toBe('<p class="md-line">x</p>');
  });
  it("keeps a link's text formatting inside one link", () => {
    expect(html("[a **b**](/x)", { links: "muddown" })).toBe('<p class="md-line"><a href="/x">a <strong>b</strong></a></p>');
    expect(html("[a **b**](/x)", { links: "none" })).toBe('<p class="md-line">a <strong>b</strong></p>');
  });
  it("makes nothing live under the none policy", () => {
    for (const line of ["[x](cmd:look)", "[x](<cmd:drop all>)", "[x](https://example.com)", "<https://example.com>", "https://example.com", "![alt](https://example.com/a.png)"]) {
      expect(html(line, { links: "none" })).not.toMatch(/<a |href/);
    }
  });
  it("makes nothing live when no policy is given", () => {
    expect(html("[x](cmd:look) [y](https://example.com)")).not.toMatch(/<a |href/);
  });
  it("never draws an OSC 8 address", () => {
    expect(html("x", { links: "muddown", styles: [[{ start: 0, length: 1, style: { link: "cmd:quit" } }]] })).toBe('<p class="md-line">x</p>');
  });
  it.each(["<script>alert(1)</script>", '<img src=x onerror="alert(1)">', `"'&<>`])("escapes %j wherever text can appear", (hostile) => {
    const places = [hostile, `# ${hostile}`, `- ${hostile}`, `- [ ] ${hostile}`, `> ${hostile}`, `\`${hostile}\``, "```" + hostile + "\n" + hostile + "\n```",
      `| ${hostile} |\n|---|\n| ${hostile} |`, `<details>\n<summary>${hostile}</summary>\n</details>`, `[${hostile}](https://example.com "${hostile}")`, `[x](<cmd:${hostile}>)`];
    for (const markdown of places) for (const links of ["muddown", "none"] as const) {
      const out = html(markdown, { links, table: { grid: hostile as "rows" } });
      expect(out).not.toMatch(/<script|<img/);
      expect(out.replace(/<\/?[a-z][a-z0-9]*(?: [a-z-]+="[^"<>]*")*>/g, "")).not.toMatch(/[<>]/);   // only whole, known-shape tags hold a bracket
      const allowed = ["class", "href", "rel", "title", "role", "value", "scope", "open", "style", "aria-label", "data-scheme", "data-target", "data-task", "data-state", "data-grid", "data-stripes", "data-language"];
      for (const [, name] of out.matchAll(/ ([a-z-]+)="/g)) expect(allowed).toContain(name);          // text never holds a bare quote, so each match is a real attribute
    }
  });
  it("escapes a title and a game target that hold markup", () => {
    expect(html('[x](/a "<b>&\'")', { links: "muddown" })).toBe('<p class="md-line"><a href="/a" title="&lt;b&gt;&amp;&#39;">x</a></p>');
    expect(html("[x](<cmd:say \"hi\" & 'bye'>)", { links: "muddown" })).toBe(
      '<p class="md-line"><a href="#" class="game-link" data-scheme="cmd" data-target="say &quot;hi&quot; &amp; &#39;bye&#39;">x</a></p>');
  });
  it("leaves out a table hint it does not know", () => {
    expect(html("| a |\n|---|", { table: { grid: "bogus" as "rows" } })).not.toContain("data-grid");
    expect(html("| a |\n|---|", { table: { stripes: "bogus" as "rows" } })).not.toContain("data-stripes");
  });
  it("draws only <details>, </details> and <summary> lines as elements", () => {
    expect(html("<details onclick=x>\n<b>bold</b>\n</details>")).not.toMatch(/<details|<b>/);
  });
  it("removes container fence lines and keeps each line's styles", () => {
    expect(html(':::room{id="x"}\n# Hall\nred\n:::', { styles: [[], [], [{ start: 0, length: 3, style: { fg: { kind: "palette", index: 1 } } }], []] })).toBe(
      '<h1 class="md-line">Hall</h1><p class="md-line"><span class="fg-1">red</span></p>');
    expect(html(":::system\nx\n:::")).toBe('<p class="md-line">x</p>');
  });
  it("keeps a fence-shaped line inside a code block as a line of code", () => {
    expect(html("```\n:::\n```")).toBe('<pre class="md-code"><div class="md-line md-code-line">:::</div></pre>');
    expect(html("~~~\n:::system\n:::room{id=\"x\"}\n~~~\n:::")).toBe(
      '<pre class="md-code"><div class="md-line md-code-line">:::system</div><div class="md-line md-code-line">:::room{id=&quot;x&quot;}</div></pre>');
  });
  it("draws nothing for an empty message", () => { expect(html("")).toBe(""); });
});

describe("MarkdownDrawer", () => {
  it("adds later lines without redrawing earlier ones", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    const first = ["| a |", "|---|", "| 1 |"].flatMap((text) => drawer.add(reader.line(text)));
    const later = drawer.add(reader.line("| 2 |"));
    expect(later).toEqual([{ op: "leaf", html: '<tr class="md-line"><td>2</td></tr>' }]);
    expect(stepsToHtml([...first, ...later])).toBe(html("| a |\n|---|\n| 1 |\n| 2 |", { links: "none" }));
  });
  it("replaces a paragraph that became a table header", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    drawer.add(reader.line("| a |"));
    expect(drawer.add(reader.line("|---|"))[0]).toEqual({ op: "drop" });
  });
  it("drops a continuation that became a table header before it closes the list", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    const lines = ["- a", "  | h |", "  |---|"];
    const before = lines.slice(0, 2).flatMap((text) => drawer.add(reader.line(text)));
    const steps = drawer.add(reader.line(lines[2]));
    expect(steps.slice(0, 4)).toEqual([{ op: "drop" }, { op: "close" }, { op: "close" }, { op: "open", tag: "table", attrs: { class: "md-table" } }]);
    const all = stepsToHtml([...before, ...steps]);
    expect(all).toBe(
      '<ul><li><span class="md-line md-item-text">a</span></li></ul>' +
      '<table class="md-table"><thead><tr class="md-line"><th scope="col">h</th></tr></thead><tbody></tbody></table>');
    expect(all).toBe(html(lines.join("\n"), { links: "none" }));
  });
  it("reopens what a line needs in a new block", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    for (const text of ["<details>", "<summary>s</summary>", "> - a"]) drawer.add(reader.line(text));
    drawer.newBlock();
    expect(stepsToHtml(drawer.add(reader.line(">   more")))).toBe('<div class="md-section-rest"><blockquote><ul><li class="md-continued"><p class="md-line md-continuation">more</p></li></ul></blockquote></div>');
    const header = new MarkdownDrawer({ links: "none" });
    const r2 = new LineReader();
    header.add(r2.line("| a |"));
    header.newBlock();
    const steps = header.add(r2.line("|---|"));
    expect(steps.some((step) => step.op === "drop")).toBe(false);
    expect(stepsToHtml(steps)).toContain("<thead>");
  });
  it("removes from the previous block a row that became a table header in a new block", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    drawer.add(reader.line("| a |"));
    drawer.newBlock();
    const steps = drawer.add(reader.line("|---|"));
    expect(steps[0]).toEqual({ op: "dropPrevious" });
    expect(steps.filter((step) => step.op === "dropPrevious" || step.op === "drop")).toHaveLength(1);
  });
  it("removes nothing from a previous block when the message drew nothing there", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    drawer.newBlock();
    const result = reader.line("<summary>s</summary>");
    expect(drawer.add(result).some((step) => step.op === "dropPrevious")).toBe(false);
  });
  it("draws a summary that arrives first in a new block as a paragraph, removing the placeholder from the previous block", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    expect(stepsToHtml(drawer.add(reader.line("<details>")))).toBe('<details class="md-section"><summary class="md-line">Details</summary></details>');
    reader.prompt();
    drawer.newBlock();
    const result = reader.line("<summary>**s**</summary>");
    expect(result.replacesLast).toBe(true);
    const steps = drawer.add(result);
    expect(steps[0]).toEqual({ op: "dropPrevious" });
    expect(steps.some((step) => step.op === "drop")).toBe(false);
    expect(stepsToHtml(steps)).toBe('<div class="md-section-rest"><p class="md-line"><strong>s</strong></p></div>');
  });
  it("draws a code block and a table that carry on in a new block in their continuing forms", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none", table: { grid: "all", stripes: "none" } });
    for (const text of ["```c", "a"]) drawer.add(reader.line(text));
    drawer.newBlock();
    expect(stepsToHtml(drawer.add(reader.line("b")))).toBe('<pre class="md-code"><div class="md-line md-code-line">b</div></pre>');
    for (const text of ["```", "| h |", "|---|"]) drawer.add(reader.line(text));
    drawer.newBlock();
    expect(stepsToHtml(drawer.add(reader.line("| 1 |")))).toBe('<table class="md-table" data-grid="all" data-stripes="none"><tbody><tr class="md-line"><td>1</td></tr></tbody></table>');
  });
  it("draws an item that carries on after a blank line in its continuing form", () => {
    expect(html("1. a\n\n   b\n2. c")).toBe(
      '<ol><li value="1"><span class="md-line md-item-text">a</span></li></ol><div class="md-line md-blank"></div>' +
      '<ol><li class="md-continued"><p class="md-line md-continuation">b</p></li><li value="2"><span class="md-line md-item-text">c</span></li></ol>');
  });
  it("opens only what the next line needs in a new block", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    for (const text of ["| a |", "|---|", "| 1 |"]) drawer.add(reader.line(text));
    reader.prompt();
    drawer.newBlock();
    expect(stepsToHtml(drawer.add(reader.line("| 2 |")))).toBe('<p class="md-line">| 2 |</p>');
  });
  it("counts the tasks drawn so far", () => {
    const reader = new LineReader();
    const drawer = new MarkdownDrawer({ links: "none" });
    for (const text of ["- [ ] a", "- b", "1. [x] c"]) drawer.add(reader.line(text));
    expect(drawer.tasks).toBe(2);
  });
  it("draws one md-line element for each record", () => {
    let checked = 0;
    for (const vector of loadVectors()) {
      const lines = readerLines(vector);
      if (lines === null) continue;
      const reader = new LineReader();
      const drawer = new MarkdownDrawer({ links: "muddown" });
      const steps: DrawStep[] = [];
      const records: MarkdownLine[] = [];
      for (const text of lines) {
        const result = reader.line(text);
        if (result.replacesLast) records.pop();
        records.push(...result.lines);
        steps.push(...drawer.add(result));
      }
      reader.end();
      const drawn = records.filter((record) => !(record.kind === "tableHeader" && record.cells.every((cell) => cell.text === ""))).length;
      const out = stepsToHtml(steps);
      expect(out.match(/class="md-line[ "]/g)?.length ?? 0, vector.id).toBe(drawn);
      checked++;
    }
    expect(checked).toBe(164);
  });
});

describe("stepsToHtml", () => {
  it("closes containers still open and escapes attribute values", () => {
    expect(stepsToHtml([{ op: "open", tag: "pre", attrs: { class: "md-code", "data-language": '"><x' } }, { op: "leaf", html: "<br>" }])).toBe(
      '<pre class="md-code" data-language="&quot;&gt;&lt;x"><br></pre>');
  });
  it("removes the leaf added last on a drop", () => {
    expect(stepsToHtml([{ op: "leaf", html: "<p>a</p>" }, { op: "open", tag: "ul" }, { op: "leaf", html: "<p>b</p>" }, { op: "drop" }, { op: "close" }])).toBe("<p>a</p><ul></ul>");
  });
});

describe("validMark", () => {
  it("accepts only a named mark or six hexadecimal digits", () => {
    expect(["ok", "busy", "ff8800", "FF8800"].map(validMark)).toEqual(["ok", "busy", "ff8800", "FF8800"]);
    expect(['ok" onload="x', "none", "fff", "#ff8800", 7, undefined].map(validMark)).toEqual(Array(6).fill(undefined));
  });
});

describe("the osc8 link policy", () => {
  const telnetLinks = (keys: string[] = []): TelnetLinks => {
    let n = 0;
    return { fromMarkdown: (link) => (/^send:/.test(link.destination) ? `md${++n}` : null), has: (key) => keys.includes(key) };
  };
  const osc8 = (markdown: string, keys: string[] = [], styles?: StyleRange[][]) => html(markdown, { links: "osc8", telnetLinks: telnetLinks(keys), styles });

  it("wraps a Markdown link in a keyed span, with no a element", () => {
    expect(osc8("[look](<send:look>)")).toBe('<p class="md-line"><span class="osc-link md-link" data-link="md1">look</span></p>');
  });
  it("keeps the text of a destination that gives no record", () => {
    for (const destination of ["<cmd:drop all>", "javascript:alert(1)", "telnet://h:1"]) {
      expect(osc8(`[x](${destination})`), destination).toBe('<p class="md-line">x</p>');
    }
  });
  it("makes no link in a code block", () => {
    expect(osc8("```\n[x](<send:x>)\n```")).not.toContain("osc-link");
  });
  it("wraps spans that hold an OSC 8 key with a record, and keeps bold inside the one span", () => {
    const styles: StyleRange[][] = [[{ start: 0, length: 7, style: { link: "l1" } }]];
    expect(osc8("x**b**y", ["l1"], styles)).toBe('<p class="md-line"><span class="osc-link" data-link="l1">x<strong>b</strong>y</span></p>');
    expect(osc8("x**b**y", [], styles)).toBe('<p class="md-line">x<strong>b</strong>y</p>');
  });
  it("gives the box of a task the key of the link in its text", () => {
    expect(osc8("- [ ] [look](<send:look>)")).toContain('<span class="md-box" role="img" data-state="open" aria-label="not done" data-link="md1"></span>');
    expect(osc8("- [ ] plain")).not.toContain("data-link");
  });
  it("wraps an OSC 8 key in a code block, and leaves Markdown link syntax there as text", () => {
    const styles: StyleRange[][] = [[], [{ start: 0, length: 3, style: { link: "l1" } }], [], []];
    const out = osc8("```\nabc\n[x](<send:x>)\n```", ["l1"], styles.concat([[]]).slice(0, 4));
    expect(out).toContain('<span class="osc-link" data-link="l1">abc</span>');
    expect(out).toContain("[x](&lt;send:x&gt;)");
    expect(out).not.toContain("md-link");
  });
  it("needs a TelnetLinks for the osc8 policy, and without one draws no links", () => {
    // @ts-expect-error: the osc8 policy needs telnetLinks
    expect(html("[look](<send:look>)", { links: "osc8" })).toBe('<p class="md-line">look</p>');
    // @ts-expect-error: the osc8 policy needs telnetLinks
    expect(new MarkdownDrawer({ links: "osc8" }).add(new LineReader().line("x")).length).toBeGreaterThan(0);
  });
});
