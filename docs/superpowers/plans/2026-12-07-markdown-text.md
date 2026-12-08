# Markdown Text in the Web Client Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a telnet game marks text as Markdown (OSC 67), `/connect` draws headings, lists, tables, code blocks, folding sections, marks and task boxes; and MUDdown's own markup becomes the same dialect, read by the same parser and drawn by the same code on `/play`, `/connect` and the desktop app.

**Architecture:** A hand-written line reader in `@muddown/parser` turns one Markdown line at a time into the line records the standard's test vectors describe. `@muddown/telnet` gains a tracker that reads OSC 67 and says which lines are Markdown and which message each belongs to. `@muddown/client` turns that into `narrative` and `update` messages, and a DOM-free drawing layer turns line records into a list of steps that a string builder (`renderMuddown`) and the page both follow, so later lines are added without redrawing earlier ones.

**Tech Stack:** TypeScript (strict, ES2022, ESM), vitest 5, Astro 7, `@playwright/test` (Chromium), Turborepo, `gh stack`.

**Spec:** `docs/superpowers/specs/2026-12-07-markdown-text-design.md` — read it before any task. The dialect and the sequences are defined by `packages/spec/standards/markdown-text/markdown-text-for-muds.mediawiki` ("the standard"); `VECTORS.md` beside it defines the line model. This plan does not restate the standard. Where this plan's prose and a test vector disagree, the vector wins.

## Global Constraints

- TypeScript strict; `import type` for type-only imports; `node:` prefix for built-ins; `.js` extensions in relative imports; no `any`; no `as` where a type guard works; discriminated unions over optional fields for variants.
- The standard is a draft. The number `67`, the name `MARKDOWN` and the version `1` each appear once, as `MARKDOWN_OSC`, `MARKDOWN_VARIABLE` and `MARKDOWN_VERSION` in `packages/telnet/src/constants.ts`. Tests may write the literal bytes.
- No DOM in `packages/telnet`, `packages/parser` or `packages/client`. `packages/telnet` keeps project 1's rule: no Node built-ins, no timers, no runtime dependencies in `src/` (tests may use `node:fs`).
- No new runtime dependency anywhere. The reader is written by hand. No code copied from Mudlet, mudlet-web (GPL), marked or markdown-it.
- `renderMuddown(muddown: string): string` keeps its signature.
- Untrusted input: every piece of game or server text that reaches HTML goes through `escapeHtml`, attribute values included. For a telnet game's message no `a` element and no `href` is ever produced.
- Limits, exact: 8 levels of quote, 8 of list, 4 of section, 64 table columns, 8,192 characters in a line, 64 remembered message names, 250 characters of OSC 67 data (a 256-byte sequence with `BEL`), 200 lines per message, 5,000 lines of scrollback, quiet wait 250 ms. A line beyond a limit is shown as a paragraph; text is never dropped.
- The both-forms rule for the readers that are not replaced (Layer 0): a game link is `[label](scheme:target)` as today, or `[label](<scheme:target>)` where `target` is any run of characters other than `<` and `>`. The target is taken as written in both forms. Both forms give the same scheme, target and label.
- The files in `packages/spec/standards/markdown-text/` are copies. Do not edit them.
- No captured game text is committed. Stub scripts and test text are written by hand; StickMUD is a private repository. No local machine path appears in any committed file.
- Not in this project: clickable links from telnet games, a switch to turn Markdown off, GMCP, images, colouring code by language, a features-page entry, a navigation change, wiki player pages. The ANSI, mobile and Discord renderers change only in Layer 0. The `type` union of `ServerMessage` does not change.
- Every commit uses `git commit -s`. No `Co-Authored-By` trailers and no "Generated with" footers, in commits or pull requests.
- Never run `git push --force`, `git reset --hard`, `git clean -f`, `git restore .`, `git checkout .`, `git branch -D`, or `--no-verify`. Keep each git command plain and on its own (no `git -C`, no pipes or loops around git).
- A failing test may not be made to pass by skipping it, retrying it, adding a sleep, loosening its assertion, or declaring its error as expected. Three failed attempts at one failure: stop and ask the owner.
- Work happens in the worktree `.claude/worktrees/markdown-text`. Each layer is its own branch, created from the previous layer's branch: `markdown/design` (this plan) → `markdown/link-forms` → `markdown/line-reader` → `markdown/stream` → `markdown/messages` → `markdown/connect` → `markdown/dialect`. Do not push; Task 25 handles shipping.
- Run `npm run test:all` before the last commit of each layer.

## Review Focus

Failure modes the spec implies that are most likely to bite a player. Each has a test in the task named.

1. **A sequence is cut by a frame boundary.** A stream holding OSC 67 sequences, colour codes and a multi-byte character, split at every byte, gives the same events as when it arrives whole. (Task 12)
2. **A game sends text built to become live.** `[x](<cmd:drop all>)`, `[x](javascript:alert(1))`, `<script>`, `<img onerror>`, `<details onclick=…>`, a link title holding a quote, a fence language holding a quote, a mark or table hint holding markup: the output has no `a`, `script` or `img` element and no attribute the game chose the name of. (Tasks 15, 18)
3. **A game leaves something open, or goes quiet.** An unclosed fence followed by Markdown off, a table header whose delimiter row never comes, a section never closed, a message still open at disconnect: every line is shown, and plain lines after it are plain. (Tasks 7, 8, 12)
4. **A change names something that is gone or not there yet.** An unknown name, the 65th-oldest name, a task number past the last task, a message that has scrolled away: nothing changes and nothing throws. (Tasks 11, 16, 19)
5. **A flood.** A message of thousands of lines, nesting past every limit, 65 columns: the reader shows what it cannot place as paragraphs, an envelope never holds more than 200 lines, a block of the page never more than 1,000, and the page never more than 5,000. (Tasks 8, 14, 16, 18)

---

## File structure

| File | Responsibility |
|------|----------------|
| `packages/shared/src/index.ts` | Types: `StyleRange`, `MarkdownSpan`, `MarkdownLine`, `MessageMark`, `TableHints`, `UpdateMessage`; `TextStyle.link` |
| `packages/parser/src/inline.ts` (new) | Inline markup of one line: emphasis, code spans, links, escapes, style ranges carried onto content text |
| `packages/parser/src/line-reader.ts` (new) | `LineReader`: the line rules, block state, limits |
| `packages/parser/tests/vectors.ts` (new) | Loads the vectors; converts line records to the vectors' shape. Imported by the telnet and client tests too |
| `packages/telnet/src/markdown.ts` (new) | `parseMarkdownSequence`, `MarkdownTracker` |
| `packages/telnet/src/ansi.ts`, `lines.ts`, `negotiator.ts`, `client.ts` | OSC ends at a line feed; OSC 8 address on runs; where an OSC arrived; the capability; the chain |
| `packages/client/src/telnet-messages.ts` (new) | `TelnetMessageBuilder`: client events to messages, with no socket |
| `packages/client/src/markdown-html.ts` (new) | `MarkdownDrawer`, `DrawStep`, `stepsToHtml`, `renderMarkdownMessage` |
| `packages/client/src/markdown-transcript.ts` (new) | `MarkdownTranscript`: which reader and drawer a message part goes to; applying changes |
| `apps/website/src/lib/markdown-dom.ts` (new) | Applies `DrawStep`s to the page |
| `apps/website/src/pages/connect.astro`, `src/styles/global.css` | The page and its look |

---

## Layer 0 — Both forms of a command link (branch `markdown/link-forms`)

This layer can merge and ship on its own. It changes six readers so each accepts `[label](<scheme:target>)` beside today's form. Nothing writes the new form yet.

### Task 1: Parser, server and client readers

**Files:**
- Modify: `packages/parser/src/index.ts` (`GAME_LINK`, line 17), `packages/server/src/compliance.ts` (line 98), `packages/client/src/renderer.ts` (`inlineFormat`), `packages/client/src/terminal-renderer.ts` (line 509)
- Test: `packages/parser/tests/extractLinks.test.ts`, `packages/server/tests/compliance.test.ts`, `packages/client/tests/renderer.test.ts`, `packages/client/tests/terminal-renderer.test.ts`

**Interfaces:**
- Produces: no new names. Each reader follows the both-forms rule in Global Constraints.

- [ ] **Step 1: Write the failing tests.** In each test file add a `describe("command link between angle brackets")` with these cases, using that file's existing helpers:

```ts
// extractLinks.test.ts
expect(extractLinks("[open chest](<cmd:open chest>)")).toEqual(extractLinks("[open chest](cmd:open chest)"));
expect(extractLinks("[open chest](<cmd:open chest>)")).toEqual([{ scheme: "cmd", target: "open chest", displayText: "open chest" }]);
expect(extractLinks("[x](<cmd:a>b>)")).toEqual([]);

// renderer.test.ts
expect(inlineFormat("[open chest](<cmd:open chest>)")).toBe(inlineFormat("[open chest](cmd:open chest)"));
expect(inlineFormat("[open chest](<cmd:open chest>)")).toContain('data-target="open chest"');
expect(inlineFormat("[x](<javascript:alert(1)>)")).not.toContain("<a");
```

  In `terminal-renderer.test.ts`: for each link mode the file already tests, rendering `- [Attack](<cmd:attack goblin>)` gives the same string as rendering `- [Attack](cmd:attack goblin)`. In `compliance.test.ts`: a message whose only link is `[go](<cmd:go north>)` reports interactive links, exactly as `[go](cmd:go north)` does.

- [ ] **Step 2: Run them.** `npx vitest run tests/extractLinks.test.ts` in `packages/parser`, and the matching file in each other package. Expected: the new cases FAIL (no link found); every existing case passes.

- [ ] **Step 3: Change the four patterns.** In `inlineFormat` the text is already HTML-escaped when the pattern runs, so the brackets it meets are `&lt;` and `&gt;`. Change nothing else in these functions.

- [ ] **Step 4: Run the four packages' suites.** `npx turbo run test --filter=@muddown/parser --filter=@muddown/server --filter=@muddown/client`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -s -m "feat: read command links written between angle brackets"`

### Task 2: Discord and mobile readers

**Files:**
- Modify: `packages/discord-bridge/src/render.ts` (`extractGameLinks`, line 204), `apps/mobile/src/components/MuddownView.tsx` (`INLINE_RE`, line 29, and `parseInline`'s use of its groups)
- Test: `packages/discord-bridge/tests/render.test.ts`

**Interfaces:**
- Produces: no new names.

- [ ] **Step 1: Write the failing test** in `render.test.ts`:

```ts
it("reads a command link written between angle brackets", () => {
  expect(extractGameLinks('- ["Tell me more"](<cmd:talk crier more>)')).toEqual(extractGameLinks('- ["Tell me more"](cmd:talk crier more)'));
  expect(extractGameLinks("[x](<cmd:attack goblin>)")).toHaveLength(1);
});
```

- [ ] **Step 2: Run it.** `npx vitest run tests/render.test.ts` in `packages/discord-bridge`. Expected: FAIL on the first assertion.
- [ ] **Step 3: Change the two patterns.** `apps/mobile` has no test runner, so keep its change to the pattern and the group numbers `parseInline` reads; update the comment that lists the match groups.
- [ ] **Step 4: Verify.** `npx turbo run test --filter=@muddown/discord-bridge` → PASS. In `apps/mobile`: `npx tsc --noEmit` → no errors. Then check the mobile pattern by hand: paste the new `INLINE_RE` literal into `node -e` with the two strings `[a](<cmd:open chest>)` and `[a](cmd:open chest)` and confirm both give scheme `cmd` and target `open chest`. Say in the report that this reader has no automated test.
- [ ] **Step 5: Run `npm run test:all`, then commit.** `git commit -s -m "feat(discord-bridge,mobile): read command links written between angle brackets"`

---

## Layer 1 — Types and the line reader (branch `markdown/line-reader`)

Read the standard's "The Dialect" section and `VECTORS.md` in full before Task 3.

### Task 3: Types, the vector harness, paragraphs and emphasis

**Files:**
- Modify: `packages/shared/src/index.ts`, `packages/parser/src/index.ts` (re-exports), `turbo.json`
- Create: `packages/parser/src/inline.ts`, `packages/parser/src/line-reader.ts`, `packages/parser/tests/vectors.ts`, `packages/parser/tests/line-reader.vectors.test.ts`, `packages/parser/tests/inline.test.ts`

**Interfaces:**
- Produces in `packages/shared/src/index.ts`, after `TextRun`:

```ts
// TextStyle gains:  link?: string;   // address of an OSC 8 hyperlink covering the text. Recorded; never drawn or activated.

/** A range of a line's text, in UTF-16 units, and the style that arrived with it. */
export interface StyleRange { start: number; length: number; style: TextStyle }

export interface MarkdownLink { destination: string; title?: string }

/** A styled range of a line's content text. Spans are in order and do not overlap. */
export interface MarkdownSpan {
  start: number; length: number;
  bold?: true; italic?: true; strike?: true; code?: true;   // set by Markdown
  link?: MarkdownLink;                                      // a Markdown link
  style?: TextStyle;                                        // what arrived from outside Markdown
}

export interface MarkdownCell { text: string; spans?: MarkdownSpan[] }
export type ColumnAlign = "left" | "center" | "right" | "none";

interface MarkdownLineBase { quote?: number; section?: number }
interface MarkdownTextLine extends MarkdownLineBase { text: string; spans?: MarkdownSpan[] }
type TaskState = "open" | "done";

/** One line a client shows, as VECTORS.md defines it. Depths count from 1 and are left out at 0. */
export type MarkdownLine =
  | (MarkdownLineBase & { kind: "blank" })
  | (MarkdownLineBase & { kind: "rule" })
  | (MarkdownTextLine & { kind: "paragraph" })
  | (MarkdownTextLine & { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6 })
  | (MarkdownTextLine & { kind: "item"; list: number; marker: "bullet"; task?: TaskState })
  | (MarkdownTextLine & { kind: "item"; list: number; marker: "ordered"; number: number; task?: TaskState })
  | (MarkdownTextLine & { kind: "continuation"; list: number })
  | (MarkdownTextLine & { kind: "code"; language?: string; first?: true })   // `first`: the first line of its code block; not in the vectors
  | (MarkdownLineBase & { kind: "tableHeader"; align: ColumnAlign[]; cells: MarkdownCell[] })
  | (MarkdownLineBase & { kind: "tableRow"; cells: MarkdownCell[] })
  | (MarkdownTextLine & { kind: "summary"; section: number; open?: true });
```

  If a vector shows a field on a kind this type lacks, add it to the type: the vectors win.

- Produces in `packages/parser/src/inline.ts`: `parseInline(text: string, ranges?: StyleRange[]): { text: string; spans: MarkdownSpan[] }`. `text` out is the content text. A range in is carried onto the content characters it covered; a stretch with Markdown attributes and a range is one span carrying both.
- Produces in `packages/parser/src/line-reader.ts`:

```ts
export const MAX_QUOTE_DEPTH = 8, MAX_LIST_DEPTH = 8, MAX_SECTION_DEPTH = 4, MAX_TABLE_COLUMNS = 64, MAX_LINE_LENGTH = 8192;

export interface ReadResult {
  lines: MarkdownLine[];
  /** The first of `lines` takes the place of the line this reader returned last. */
  replacesLast?: true;
}

export class LineReader {
  /** Read one Markdown line (no line end, escape sequences already removed). */
  line(text: string, ranges?: StyleRange[]): ReadResult;
  /** A prompt was shown. */
  prompt(): void;
  /** The message ended. */
  end(): void;
}
```

- Produces in `packages/parser/tests/vectors.ts`:

```ts
export interface Vector { id: string; group: string; rule: string; input: Array<string | { telnet: "GA" | "EOR" }>; messages: Record<string, unknown>[]; lines: Record<string, unknown>[] }
export function loadVectors(): Vector[];                       // reads ../../spec/standards/markdown-text/markdown-test-vectors.json
/** The Markdown lines of a vector the reader can run alone, or null. */
export function readerLines(vector: Vector): string[] | null;
/** A line record in the vectors' shape. `message` is the vector's message index. */
export function toVectorLine(line: MarkdownLine, message: number): Record<string, unknown>;
/** A plain line's runs in the vectors' shape: { kind: "plain", text, spans? }. */
export function toVectorPlain(runs: TextRun[]): Record<string, unknown>;
```

  `readerLines` returns lines only when the vector's input is one string that starts with `ESC ] 67 ; 1 ESC \`, ends with `ESC ] 67 ; 0 ESC \`, holds no other `ESC` or `BEL`, and every expected line has `message: 0`. It splits on `\n`, drops a `\r` before each, and drops the empty piece after the last newline. **164 vectors qualify.** `toVectorLine` follows `VECTORS.md`: a `blank` or `rule` gets `text: ""`; `first` is dropped; in a span, `style.fg` and `style.bg` become the SGR parameters that set them (`"31"`, `"92"`, `"38;5;208"`, `"38;2;255;136;0"`), `style.underline` becomes `underline`, `style.inverse` becomes `reverse`, and `style.link` becomes `link: { destination }`.

- [ ] **Step 1: Add the types** to `packages/shared`, and build it: `npx turbo run build --filter=@muddown/shared`.

- [ ] **Step 2: Write the harness and the failing test.** `line-reader.vectors.test.ts`:

```ts
const READY = ["emphasis", "literal"];            // each task in this layer adds its groups
const DEFERRED: string[] = [];                    // ids that wait for a later task; empty by Task 6

describe.each(loadVectors().filter((v) => READY.includes(v.group) && !DEFERRED.includes(v.id) && readerLines(v) !== null))("$group / $id", (vector) => {
  it(vector.rule, () => {
    const reader = new LineReader();
    const shown: MarkdownLine[] = [];
    for (const text of readerLines(vector) ?? []) {
      const result = reader.line(text);
      if (result.replacesLast) shown.pop();
      shown.push(...result.lines);
    }
    reader.end();
    expect(shown.map((line) => toVectorLine(line, 0))).toEqual(vector.lines);
  });
});

it("finds the vectors a reader can run alone", () => {
  expect(loadVectors()).toHaveLength(237);
  expect(loadVectors().filter((v) => readerLines(v) !== null)).toHaveLength(164);
});
```

  And `inline.test.ts`, for style ranges. Each case below is one of the standard's `color` vectors with its escape sequences taken out by hand and written as ranges; take the expected spans from that vector's `lines`: `color-around-marker`, `color-between-stars`, `color-bold-keeps-color`, `color-in-code-span`, `color-underline-over-bold-italic`. Example for `color-between-stars` (`*` then red on, then `*red**`):

```ts
const red = { fg: { kind: "palette", index: 1 } } as const;
expect(parseInline("**red**", [{ start: 1, length: 6, style: red }])).toEqual({ text: "red", spans: [{ start: 0, length: 3, bold: true, style: red }] });
```

  Add: a range that covers no content character (it lay wholly on a marker) produces no span; a range over an astral character counts two UTF-16 units.

- [ ] **Step 3: Run.** `npx vitest run` in `packages/parser`. Expected: the `emphasis` and `literal` vectors (26) and the inline cases FAIL; the count test passes.

- [ ] **Step 4: Implement** `parseInline` for escapes, code spans, emphasis and strikethrough (the standard's "Emphasis", "Code" for spans, "Escapes", "What Is Not Markdown Here"), and `LineReader.line` for the line rules 2, 3 and 12 only (blank, trimmed, paragraph). `prompt()` and `end()` exist and do nothing yet. Keep each character's original offset through inline parsing: every later task relies on a span being mappable back to the text that came in. Emphasis follows CommonMark's delimiter-run rules within one line; nothing reaches across lines.

- [ ] **Step 5: Add the vector files to the test task's inputs** in `turbo.json`, so a new draft of the standard reruns the tests:

```json
"@muddown/parser#test": {
  "dependsOn": ["build"],
  "inputs": ["$TURBO_DEFAULT$", "$TURBO_ROOT$/packages/spec/standards/**"]
}
```

- [ ] **Step 6: Run** `npx turbo run test --filter=@muddown/parser --filter=@muddown/shared`. Expected: PASS.
- [ ] **Step 7: Commit.** `git commit -s -m "feat(parser): line reader with paragraphs and emphasis"`

### Task 4: Links

**Files:**
- Modify: `packages/parser/src/inline.ts`, `packages/parser/tests/line-reader.vectors.test.ts`, `packages/parser/tests/inline.test.ts`

**Interfaces:**
- Consumes: `parseInline` from Task 3.
- Produces: `parseInline` reports links as `link: { destination, title? }` on spans. The destination is as written with backslash escapes removed and no percent-decoding. An image is its alt text as a link. The reader knows no scheme: `cmd:look`, `send:look` and `local:` are all just destinations.

- [ ] **Step 1: Add `"links"` to `READY`,** and to `inline.test.ts` the case from the vector `color-osc8-covers-markdown-link`: text `[a b c](send:y)` with a range `{ start: 3, length: 1, style: { link: "send:x" } }` gives the text unchanged and one span `{ start: 3, length: 1, style: { link: "send:x" } }` — where a range that carries `style.link` touches a Markdown link's text, no Markdown link is made and its markup is shown as typed.
- [ ] **Step 2: Run.** Expected: the 23 `links` vectors and the new case FAIL.
- [ ] **Step 3: Implement** the standard's "Links" and "Images": inline links, a destination between `<` and `>`, balanced parentheses, titles in double or single quotes, bracketed addresses (`http://`, `https://`, `mailto:` only), bare `http://` and `https://` addresses with the trailing-character rule, and what is shown as typed (reference links, a title in parentheses, a link not closed on its line).
- [ ] **Step 4: Run** `npx vitest run` in `packages/parser`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(parser): links in the line reader"`

### Task 5: Headings, rules, quotes and code blocks

**Files:**
- Modify: `packages/parser/src/line-reader.ts`, `packages/parser/tests/line-reader.vectors.test.ts`
- Create: `packages/parser/tests/line-reader.test.ts`

**Interfaces:**
- Produces: `LineReader.line` applies line rules 1, 4, 6, 8 and 9. A fence line returns no lines. The first `code` line of each block carries `first: true`. Ranges are shifted with the text as markers and leading spaces are removed.

- [ ] **Step 1: Add** `"lines", "headings", "rules", "quotes", "code", "switching"` to `READY`, and set `DEFERRED` to the ids in those groups that need a list: `quote-list`, `quote-nested-list`, `code-fence-after-list`, `lines-tab-indent`, `lines-tab-after-marker`. An id may be added to `DEFERRED` only if its input holds a list marker. In `line-reader.test.ts`:

```ts
it("carries a colour past a block marker", () => {          // the vector color-before-block-marker, by hand
  const red = { fg: { kind: "palette", index: 1 } } as const;
  expect(new LineReader().line("## Title", [{ start: 0, length: 8, style: red }]).lines).toEqual([
    { kind: "heading", level: 2, text: "Title", spans: [{ start: 0, length: 5, style: red }] },
  ]);
});
it("marks the first line of each code block", () => {
  const reader = new LineReader();
  const lines = ["```", "a", "b", "```", "```", "c", "```"].flatMap((text) => reader.line(text).lines);
  expect(lines.map((line) => line.kind === "code" && line.first === true)).toEqual([true, false, true]);
});
it("shows a ninth level of quote as a paragraph", () => {
  expect(new LineReader().line("> ".repeat(9) + "deep").lines[0]).toMatchObject({ kind: "paragraph" });
});
it("shows a line of 8,193 characters as a paragraph", () => {
  const text = "# " + "x".repeat(8191);
  expect(new LineReader().line(text).lines).toEqual([{ kind: "paragraph", text }]);
});
it("keeps a colour inside a code block", () => {             // color-in-fence, by hand: take the expected spans from the vector
});
```

- [ ] **Step 2: Run.** Expected: the newly listed vectors and the new cases FAIL.
- [ ] **Step 3: Implement.** A line longer than `MAX_LINE_LENGTH`, and a quote deeper than `MAX_QUOTE_DEPTH`, is a paragraph holding the line as typed.
- [ ] **Step 4: Run** `npx vitest run` in `packages/parser`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(parser): headings, rules, quotes and code blocks"`

### Task 6: Lists and tasks

**Files:**
- Modify: `packages/parser/src/line-reader.ts`, `packages/parser/tests/line-reader.vectors.test.ts`, `packages/parser/tests/line-reader.test.ts`

**Interfaces:**
- Produces: line rules 10 and 11. `item` and `continuation` records with `list`, `marker`, `number`, `task`.

- [ ] **Step 1: Add `"lists"` to `READY` and delete `DEFERRED`** (the constant and its use). Add to `line-reader.test.ts`: a ninth level of list is shown as a paragraph and the eight above it stay items; a range over `- **a**` lands on the `a` of the item's text.
- [ ] **Step 2: Run.** Expected: the 28 `lists` vectors, the five deferred ones and the new cases FAIL.
- [ ] **Step 3: Implement** the standard's "Lists".
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(parser): lists and task items"`

### Task 7: Tables

**Files:**
- Modify: `packages/parser/src/line-reader.ts`, `packages/parser/tests/line-reader.vectors.test.ts`, `packages/parser/tests/line-reader.test.ts`

**Interfaces:**
- Produces: line rule 7. A row tried as a header is returned at once as a `paragraph`. When the next line is a delimiter row with as many cells, `line()` returns `{ lines: [tableHeader], replacesLast: true }`. `prompt()` ends a table and makes a waiting header an ordinary paragraph. A delimiter row otherwise returns no lines.

- [ ] **Step 1: Add `"tables"` to `READY`,** and to `line-reader.test.ts`:

```ts
it("shows a possible header at once and replaces it when the delimiter row arrives", () => {
  const reader = new LineReader();
  expect(reader.line("| a | b |")).toEqual({ lines: [{ kind: "paragraph", text: "| a | b |" }] });
  expect(reader.line("|---|--:|")).toEqual({ lines: [{ kind: "tableHeader", align: ["none", "right"], cells: [{ text: "a" }, { text: "b" }] }], replacesLast: true });
  expect(reader.line("| 1 | 2 |").lines).toEqual([{ kind: "tableRow", cells: [{ text: "1" }, { text: "2" }] }]);
});
it("ends a table at a prompt", () => {                       // table-ends-at-prompt
  const reader = new LineReader();
  for (const text of ["| a |", "|---|", "| 1 |"]) reader.line(text);
  reader.prompt();
  expect(reader.line("| 2 |").lines).toEqual([{ kind: "paragraph", text: "| 2 |" }]);
});
it("leaves a waiting header a paragraph after a prompt", () => {   // table-header-pending-at-prompt
  const reader = new LineReader();
  reader.line("| a |");
  reader.prompt();
  expect(reader.line("|---|")).toEqual({ lines: [{ kind: "paragraph", text: "|---|" }] });
});
it("shows a table of 65 columns as paragraphs", () => {
  const reader = new LineReader();
  const row = "|" + " x |".repeat(65);
  reader.line(row);
  const result = reader.line("|" + "---|".repeat(65));
  expect(result.replacesLast).toBeUndefined();
  expect(result.lines[0]).toMatchObject({ kind: "paragraph" });
});
it("treats a header cell that held only a colour change as empty", () => {   // table-empty-header-color, by hand
});
```

- [ ] **Step 2: Run.** Expected: the 17 `tables` vectors and the new cases FAIL.
- [ ] **Step 3: Implement** the standard's "Tables". Table hints are not the reader's business.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(parser): tables"`

### Task 8: Sections, limits and the end of a message

**Files:**
- Modify: `packages/parser/src/line-reader.ts`, `packages/parser/tests/line-reader.vectors.test.ts`, `packages/parser/tests/line-reader.test.ts`

**Interfaces:**
- Produces: line rule 5. A `<details>` line returns the section's `summary` at once, with empty text; a `<summary>` line straight after it returns the summary with its text and `replacesLast: true`. `end()` closes everything open, so the reader can be used for another message.

- [ ] **Step 1: Add `"sections"` to `READY`, then replace `READY` and its filter with nothing:** every vector for which `readerLines` is not null now runs. Add to `line-reader.test.ts`:

```ts
it("shows a fifth level of section as paragraphs and still pairs its closing line", () => {
  const reader = new LineReader();
  const lines = [..."12345"].flatMap(() => reader.line("<details>").lines);
  expect(lines.filter((line) => line.kind === "summary")).toHaveLength(4);
  reader.line("</details>");                                  // closes the fifth, which was never opened as a section
  expect(reader.line("inside").lines[0]).toMatchObject({ kind: "paragraph", section: 4 });
});
it("shows a section at once and fills in its summary when the summary line arrives", () => {
  const reader = new LineReader();
  expect(reader.line("<details open>")).toEqual({ lines: [{ kind: "summary", section: 1, text: "", open: true }] });
  expect(reader.line("<summary>*3* new</summary>")).toEqual({ lines: [{ kind: "summary", section: 1, text: "3 new", open: true, spans: [{ start: 0, length: 1, italic: true }] }], replacesLast: true });
});
it("closes everything at the end of a message", () => {
  const reader = new LineReader();
  for (const text of ["<details>", "- item", "```", "code"]) reader.line(text);
  reader.end();
  expect(reader.line("after").lines).toEqual([{ kind: "paragraph", text: "after" }]);
});
it("never drops a line", () => {
  // For every vector the reader can run alone: every non-space character of every input line that is not a
  // fence, a delimiter row or a details line appears in some returned line's text or cells.
});
```

  Write the last case in full; it is the anti-goal "text being dropped" as a property over 164 inputs.

- [ ] **Step 2: Run.** Expected: the 12 `sections` vectors and the new cases FAIL.
- [ ] **Step 3: Implement** the standard's "Collapsible Sections" and the paragraph after "The Dialect" on limits.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS, with 164 vector cases in `packages/parser`.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(parser): collapsible sections and the dialect's limits"`

---

## Layer 2 — The stream (branch `markdown/stream`)

Read the standard's "Marking Markdown Text", "Capability Negotiation", "Color and Other Escape Sequences", "Message Marks", "Changing a Task" and "Table Hints", and the `telnet-client` skill, before Task 9.

A known difference, accepted: the line assembler expands a tab to the next 8-column stop before the reader sees the line, and the dialect counts a leading tab as four spaces. Both tab vectors pass either way; the two differ only in how deep an item nests under an item whose text starts past column 4.

### Task 9: Where a sequence arrived, and OSC 8 addresses

**Files:**
- Modify: `packages/telnet/src/ansi.ts`, `packages/telnet/src/lines.ts`
- Test: `packages/telnet/tests/ansi.test.ts`, `packages/telnet/tests/lines.test.ts`, `packages/client/tests/text-runs.test.ts`

**Interfaces:**
- Produces in `ansi.ts`: an OSC with no terminator is abandoned at a line feed: none of it is shown, and the line feed still ends the line. An OSC 8 sequence (`8;params;address`) sets the address on every later run's `style.link` until an OSC 8 with an empty address; an SGR reset does not clear it. OSC 8 is still reported as an `osc` event.
- Produces in `lines.ts`:

```ts
// LineEvent's osc member becomes:
| { kind: "osc"; code: number; data: string; lineStart: boolean }   // true when no character of the current line has arrived

// LineAssembler gains:
/** The prompt just shown is final: forget the unfinished line, so what follows starts a new one. */
cut(): void;
```

  Two runs whose styles differ only in `link` are not merged.

- [ ] **Step 1: Write the failing tests.**

```ts
// ansi.test.ts
it("abandons an OSC at a line feed and still ends the line", () => {
  expect(new AnsiParser().push("a\x1b]67;1;mark=ok\nb")).toEqual([
    { kind: "text", text: "a", style: undefined }, { kind: "newline" }, { kind: "text", text: "b", style: undefined },
  ]);
});
it("puts an OSC 8 address on the runs it covers, across an SGR reset", () => {
  const events = new AnsiParser().push("\x1b]8;;send:x\x1b\\a\x1b[0mb\x1b]8;;\x1b\\c");
  const text = events.filter((e) => e.kind === "text");
  expect(text.map((e) => [e.text, e.style?.link])).toEqual([["a", "send:x"], ["b", "send:x"], ["c", undefined]]);
});

// lines.test.ts
it("says whether an OSC came before the line's first character", () => {
  const out = new LineAssembler().push(new AnsiParser().push("\x1b[31m\x1b]67;1\x1b\\ab\x1b]67;0\x1b\\\n"));
  expect(out.filter((e) => e.kind === "osc").map((e) => e.lineStart)).toEqual([true, false]);
});
it("starts a new line after a cut", () => {
  const lines = new LineAssembler();
  lines.push(new AnsiParser().push("> "));
  expect(lines.quiet()).toHaveLength(1);
  lines.cut();
  expect(lines.push(new AnsiParser().push("rest\n"))).toEqual([{ kind: "line", runs: [{ text: "rest" }], replaces: false }]);
});

// text-runs.test.ts
it("never draws an OSC 8 address", () => {
  const html = renderTextRuns([[{ text: "x", style: { link: "javascript:alert(1)" } }]]);
  expect(html).not.toContain("javascript");
  expect(html).not.toContain("<a");
});
```

- [ ] **Step 2: Run** the three files. Expected: the first four FAIL; the `text-runs` case passes already (it pins the rule).
- [ ] **Step 3: Implement.** Existing tests that compare `osc` line events gain `lineStart`.
- [ ] **Step 4: Run** `npx turbo run test --filter=@muddown/telnet --filter=@muddown/client`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(telnet): report where an OSC arrived and record OSC 8 addresses"`

### Task 10: Reading an OSC 67 sequence

**Files:**
- Modify: `packages/shared/src/index.ts`, `packages/telnet/src/constants.ts`, `packages/telnet/src/index.ts`
- Create: `packages/telnet/src/markdown.ts`, `packages/telnet/tests/markdown-sequence.test.ts`

**Interfaces:**
- Produces in `packages/shared/src/index.ts`:

```ts
export const MARK_NAMES = ["neutral", "ok", "info", "warn", "error", "busy"] as const;
/** One of MARK_NAMES, or a colour as six hexadecimal digits. */
export type MessageMark = string;
export interface TableHints { grid?: "none" | "rows" | "cols" | "all"; stripes?: "none" | "rows"; rowHeaders?: true }
```

- Produces in `constants.ts`: `MARKDOWN_OSC = 67`, `MARKDOWN_VARIABLE = "MARKDOWN"`, `MARKDOWN_VERSION = 1`, `MAX_MARKDOWN_NAMES = 64`, `MAX_MARKDOWN_OSC_DATA = 250`.
- Produces in `markdown.ts`:

```ts
export type MarkdownSequence =
  | { kind: "on"; name?: string; mark?: MessageMark; table?: TableHints }
  | { kind: "off" }
  | { kind: "change"; name: string; mark?: MessageMark | "none"; check?: number; uncheck?: number };

/** Read the data of an OSC 67 sequence (the text after `67;`). Null when the sequence is to be ignored. */
export function parseMarkdownSequence(data: string): MarkdownSequence | null;
```

- [ ] **Step 1: Write the failing test** `markdown-sequence.test.ts`:

```ts
it.each([
  ["1", { kind: "on" }],
  ["0", { kind: "off" }],
  ["0;anything", { kind: "off" }],
  ["1;id=craft7:mark=busy", { kind: "on", name: "craft7", mark: "busy" }],
  ["1;mark=ff8800", { kind: "on", mark: "ff8800" }],
  ["1;mark=none", { kind: "on" }],
  ["1;mark=bogus:future=1", { kind: "on" }],
  ["1;mark=ok:mark=warn", { kind: "on", mark: "warn" }],
  ["1;mark=ok:mark=bogus", { kind: "on", mark: "ok" }],
  ["1;id=bad id:mark=ok", { kind: "on", mark: "ok" }],
  ["1;id=" + "a".repeat(33), { kind: "on" }],
  ["1;grid=rows:grid=cols:grid=bogus:stripes=rows:rowheaders=1", { kind: "on", table: { grid: "cols", stripes: "rows", rowHeaders: true } }],
  ["1;grid=none", { kind: "on", table: { grid: "none" } }],
  ["1;rowheaders=2", { kind: "on" }],
  ["2;id=a:mark=none", { kind: "change", name: "a", mark: "none" }],
  ["2;id=a:check=2:mark=ok", { kind: "change", name: "a", mark: "ok", check: 2 }],
  ["2;id=a:check=1:uncheck=3", { kind: "change", name: "a", check: 1, uncheck: 3 }],
  ["2;id=a:check=1:uncheck=1", { kind: "change", name: "a" }],
  ["2;id=a:check=0", { kind: "change", name: "a" }],
  ["2;id=a:check=10000", { kind: "change", name: "a" }],
  ["2;id=a:check=+1", { kind: "change", name: "a" }],
  ["2;id=a:grid=all", { kind: "change", name: "a" }],
])("reads %j", (data, expected) => expect(parseMarkdownSequence(data)).toEqual(expected));

it.each(["", "9;x=y", "2;mark=ok", "2", "1x", "1;" + "a=b:".repeat(70)])("ignores %j", (data) => expect(parseMarkdownSequence(data)).toBeNull());

it("reads data of 250 characters and ignores 251", () => {
  expect(parseMarkdownSequence("1;note=" + "a".repeat(235) + ":mark=ok")).toEqual({ kind: "on", mark: "ok" });   // 250
  expect(parseMarkdownSequence("1;note=" + "a".repeat(236) + ":mark=ok")).toBeNull();
});
```

- [ ] **Step 2: Run.** `npx vitest run tests/markdown-sequence.test.ts` in `packages/telnet`. Expected: FAIL, `parseMarkdownSequence` not found.
- [ ] **Step 3: Implement** by the bullets under "Marking Markdown Text", the table of marks, "Changing a Mark", "Changing a Task" and "Table Hints". A value that breaks its parameter's rule is dropped before "the last one counts" is applied.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(telnet): read Markdown Text sequences"`

### Task 11: The Markdown tracker

**Files:**
- Modify: `packages/telnet/src/markdown.ts`, `packages/telnet/src/index.ts`
- Create: `packages/telnet/tests/markdown-tracker.test.ts`

**Interfaces:**
- Consumes: `LineEvent` with `lineStart` (Task 9), `parseMarkdownSequence` (Task 10).
- Produces:

```ts
export type TrackerEvent =
  | { kind: "line"; runs: TextRun[]; replaces: boolean }
  | { kind: "prompt"; runs: TextRun[]; replaces: boolean }
  | { kind: "bell" }
  | { kind: "osc"; code: number; data: string; lineStart: boolean }
  | { kind: "markdown-open"; message: number; name?: string; mark?: MessageMark; table?: TableHints }
  | { kind: "markdown-line"; message: number; text: string; ranges: StyleRange[] }
  | { kind: "markdown-close"; message: number }
  | { kind: "markdown-change"; message: number; mark?: MessageMark | "none"; check?: number; uncheck?: number };

export class MarkdownTracker {
  constructor(options: { enabled: boolean });
  push(events: LineEvent[]): TrackerEvent[];
  /** True when the unfinished line began while Markdown was on: a prompt shown now is final. */
  get lineIsMarkdown(): boolean;
  /** The assembler forgot its unfinished line (after a final prompt, or after input was sent). */
  lineEnded(): TrackerEvent[];
}
```

  Rules the tests pin:
  - `message` counts on sequences from 0 for the life of the tracker.
  - An OSC 67 event is never passed on, enabled or not. Every other event is passed on unchanged unless it is a line the tracker reports as `markdown-line`. With `enabled: false` no `markdown-*` event is ever produced.
  - A sequence with `lineStart: true` acts at once. A sequence in the middle of a line waits and acts when that line ends, in the order sent; the line itself is Markdown, or not, as things stood at its first character.
  - `markdown-line` has the line's text (its runs joined) and one range for each run that has a style.
  - A prompt is passed on as a prompt. It is never a `markdown-line`.
  - `markdown-change` is produced only for a name the tracker still holds; it holds the `MAX_MARKDOWN_NAMES` most recently used names, and a name points at the most recent message that used it. A change acts at once wherever it arrives, and leaves Markdown as it was.
  - A change that carries nothing valid produces no event.

- [ ] **Step 1: Write the failing test.** Use a helper `run(text: string, enabled = true)` that pushes `text` through `AnsiParser`, `LineAssembler` and a tracker and returns the tracker's events. Cases, with `ON = "\x1b]67;1\x1b\\"`, `OFF = "\x1b]67;0\x1b\\"`:

```ts
it("reports a message's lines between open and close", () => {
  expect(run(`Text\n${ON}# Title\n${OFF}After\n`)).toEqual([
    { kind: "line", runs: [{ text: "Text" }], replaces: false },
    { kind: "markdown-open", message: 0 },
    { kind: "markdown-line", message: 0, text: "# Title", ranges: [] },
    { kind: "markdown-close", message: 0 },
    { kind: "line", runs: [{ text: "After" }], replaces: false },
  ]);
});
it("keeps the rest of a line in the old message after an on sequence in its middle", () => {
  const kinds = run(`${ON}one \x1b]67;1;mark=ok\x1b\\more\ntwo\n${OFF}`).map((e) => [e.kind, "message" in e ? e.message : undefined, "text" in e ? e.text : undefined]);
  expect(kinds).toEqual([
    ["markdown-open", 0, undefined], ["markdown-line", 0, "one more"], ["markdown-close", 0, undefined],
    ["markdown-open", 1, undefined], ["markdown-line", 1, "two"], ["markdown-close", 1, undefined],
  ]);
});
it("reads text after an off sequence as part of its Markdown line", () => { /* `${ON}**a**${OFF} b\n*c*\n` → markdown-line "**a** b", close, then a plain line "*c*" */ });
it("starts the message at the next line when on arrives in the middle of a plain line", () => { /* `abc ${ON}*x*\n*y*\n${OFF}` → plain "abc *x*", open, markdown-line "*y*", close */ });
it("does not count a colour code as a character of the line", () => { /* `\x1b[32m${ON}x\n` → open, markdown-line with a green range */ });
it("accepts BEL as the terminator", () => {});
it("turns runs into ranges", () => {
  const line = run(`${ON}a\x1b[31mbc\x1b[0m\n`).find((e) => e.kind === "markdown-line");
  expect(line).toMatchObject({ text: "abc", ranges: [{ start: 1, length: 2, style: { fg: { kind: "palette", index: 1 } } }] });
});
it("resolves a change to the most recent message with that name", () => { /* mark-id-reused: the change names message 1 */ });
it("drops a change for an unknown name and for a name with no id", () => {});
it("forgets the oldest name after 64", () => {
  const opens = Array.from({ length: 65 }, (_, i) => `\x1b]67;1;id=m${i}\x1b\\x\n`).join("");
  const events = run(`${opens}${OFF}\x1b]67;2;id=m0:mark=ok\x1b\\\x1b]67;2;id=m1:mark=ok\x1b\\`);
  expect(events.filter((e) => e.kind === "markdown-change").map((e) => e.message)).toEqual([1]);
});
it("consumes every sequence and reports no Markdown when turned off", () => {
  expect(run(`${ON}# Title\n${OFF}\x1b]67;2;id=a:mark=ok\x1b\\`, false)).toEqual([{ kind: "line", runs: [{ text: "# Title" }], replaces: false }]);
});
it("passes other OSC sequences on", () => {});
it("says a prompt is final only when its line began with Markdown on", () => {
  // push `${ON}> ` and check lineIsMarkdown is true; push `> ` on a fresh tracker and check it is false.
});
it("applies a waiting sequence when told the line ended", () => {
  // push `abc ${ON}`, then lineEnded() returns [markdown-open 0].
});
```

  Write every commented case in full, with exact expected events.

- [ ] **Step 2: Run.** Expected: FAIL, `MarkdownTracker` not found.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` in `packages/telnet`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(telnet): track Markdown messages in the line stream"`

### Task 12: The capability, the chain, and the vectors' messages

**Files:**
- Modify: `packages/telnet/src/negotiator.ts`, `packages/telnet/src/client.ts`, `turbo.json`
- Test: `packages/telnet/tests/negotiator-subs.test.ts`, `packages/telnet/tests/client.test.ts`
- Create: `packages/telnet/tests/markdown-vectors.test.ts`

**Interfaces:**
- Consumes: `MarkdownTracker` (Task 11), `LineAssembler.cut` (Task 9), `loadVectors` from `../../parser/tests/vectors.js` (Task 3).
- Produces:

```ts
// NegotiatorOptions gains:
markdown?: boolean;          // default false. Reports the user variable MARKDOWN as "1" when true and "0" when false.

// ClientEvent becomes: { kind: "send"; … } | { kind: "echo"; … } | TrackerEvent
```

  `TelnetClient` runs the tracker after the line assembler, with `enabled: options.markdown === true`. When `promptMark()` or `quiet()` produced a prompt and the tracker's `lineIsMarkdown` was true, the client calls `lines.cut()` and then passes on `tracker.lineEnded()`. `sendLine` passes on `tracker.lineEnded()` after `lines.inputSent()`.

  NEW-ENVIRON: `MARKDOWN` is a user variable. It is in the answer to a `SEND` that names it as `USERVAR`, to a `SEND` with no names, and to a `SEND` holding a `USERVAR` with no name. A `SEND` that names it as `VAR` gets it back valueless, as any unknown `VAR` does today.

- [ ] **Step 1: Write the failing tests.**

```ts
// negotiator-subs.test.ts — use the file's helpers; the bytes are IAC SB NEW-ENVIRON … IAC SE
it("reports MARKDOWN as a user variable when asked for it by name", () => {
  // request: SEND USERVAR "MARKDOWN"   →   reply: IS USERVAR "MARKDOWN" VALUE "1"   (markdown: true)
  // same request with markdown: false or left out   →   IS USERVAR "MARKDOWN" VALUE "0"
});
it("includes MARKDOWN when asked for every variable, and for every user variable", () => {
  // request: SEND                      →   the reply of today, then USERVAR "MARKDOWN" VALUE "1"
  // request: SEND USERVAR              →   IS USERVAR "MARKDOWN" VALUE "1"
});

// client.test.ts — `bytes(...parts: Array<string | number>)` encodes strings as UTF-8 and takes numbers as bytes
const options = { clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: false, cols: 80, rows: 24 };
it("replaces a line shown after the quiet wait while Markdown is off", () => {
  const client = new TelnetClient({ ...options, markdown: true });
  client.receive(bytes("Ente"));
  expect(client.quiet()).toMatchObject([{ kind: "prompt" }]);
  expect(client.receive(bytes("r name\n"))).toMatchObject([{ kind: "line", runs: [{ text: "Enter name" }], replaces: true }]);
});
it("keeps a line shown after the quiet wait as a prompt while Markdown is on", () => {
  const client = new TelnetClient({ ...options, markdown: true });
  client.receive(bytes(`${ON}| a |\n|---|\n> `));
  expect(client.quiet()).toMatchObject([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
  expect(client.receive(bytes("| 2 |\n"))).toMatchObject([{ kind: "markdown-line", message: 0, text: "| 2 |" }]);
});
it("gives the same events however the stream is split", () => {
  const stream = bytes(`a\n\x1b]67;1;id=j:mark=busy\x1b\\# Tïtle \x1b[31m**x**\x1b[0m\n- [ ] one\n> `, IAC, GA, `\x1b]67;2;id=j:check=1\x1b\\\x1b]67;0\x1b\\é\n`);
  const whole = new TelnetClient({ ...options, markdown: true }).receive(stream);
  for (let cut = 1; cut < stream.length; cut++) {
    const client = new TelnetClient({ ...options, markdown: true });
    expect([...client.receive(stream.slice(0, cut)), ...client.receive(stream.slice(cut))]).toEqual(whole);
  }
});
it("shows every line of an unclosed message as plain once Markdown is off", () => {
  // `${ON}```\ncode\n${OFF}plain\n` → open, markdown-line "```", markdown-line "code", close, plain line "plain"
});
```

  `markdown-vectors.test.ts`: for each of the 237 vectors, feed its input to a `TelnetClient` with `markdown: true` (a string as UTF-8 bytes, `{ telnet: "GA" }` as `IAC GA`, `{ telnet: "EOR" }` as `IAC EOR`). Build the message list from the events: each `markdown-open` adds `{ id: name, mark, grid, stripes, rowheaders: 1 }` with absent fields left out; each `markdown-change` with a `mark` sets that message's mark, or removes it for `"none"`. Expect the list to equal the vector's `messages`.

- [ ] **Step 2: Run.** Expected: the new cases FAIL.
- [ ] **Step 3: Implement.** Add `"@muddown/telnet#test"` to `turbo.json` with the inputs `$TURBO_DEFAULT$`, `$TURBO_ROOT$/packages/spec/standards/**` and `$TURBO_ROOT$/packages/parser/tests/vectors.ts`.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS, with 237 cases in `markdown-vectors.test.ts`. `TelnetSession` does not pass `markdown`, so `/connect` behaves as before.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(telnet): report the MARKDOWN capability and track messages in the client"`

---

## Layer 3 — Messages and drawing (branch `markdown/messages`)

### Task 13: Message types and the specification's wire sections

**Files:**
- Modify: `packages/shared/src/index.ts`, `packages/spec/SPECIFICATION.md`

**Interfaces:**
- Produces:

```ts
// ServerMessage's meta gains four optional members (its `type` union does not change):
//   styles?: StyleRange[][];   mark?: MessageMark;   table?: TableHints;   continues?: string;

export interface UpdateMessage {
  v: 1; id: string; type: "update"; timestamp: string;
  muddown: "";
  meta: { update: { target: string; mark?: MessageMark | "none"; check?: number[]; uncheck?: number[] } };
}

export type SessionMessage = ServerMessage | TerminalMessage | UpdateMessage;
```

- [ ] **Step 1: Add the types** and build: `npx turbo run build`. Expected: every package builds. A `switch` on `SessionMessage["type"]` that no longer compiles is fixed by handling `"update"` as "ignore".
- [ ] **Step 2: Write the specification text.** In `packages/spec/SPECIFICATION.md`, with the design's "Layer 3" and "Layer 5 — The specification" as the source:
  - §6: `meta.mark`, `meta.table`, `meta.styles`, `meta.continues`, and the `update` type with its `meta.update`. State that a mark, table hints and updates are optional for a client, that a client ignores what it does not support, that a server never relies on a mark alone to say something, that an update never carries text, and that a table does not continue across a prompt shown between two parts.
  - A new section, "Terminal Text", after §6: the `terminal` type, `meta.terminal` (`lines`, `prompt`, `replaces`), the fenced fallback in `muddown`, and the rules from project 1's design (`docs/superpowers/specs/2026-12-06-telnet-web-client-design.md`): text is literal, fixed-width, colour is decoration, the output is a log region.
  - Do not change §1, §2, §4 or the version here; Task 23 does.
- [ ] **Step 3: Run the `spec-compliance` subagent** on the diff and address what it reports.
- [ ] **Step 4: Run** `npx turbo run test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(shared,spec): update message, marks, table hints and terminal text"`

### Task 14: From client events to messages

**Files:**
- Create: `packages/client/src/telnet-messages.ts`, `packages/client/tests/telnet-messages.test.ts`
- Modify: `packages/client/src/telnet-session.ts`, `packages/client/src/index.ts`, `apps/website/src/pages/connect.astro`, `packages/e2e/protocol/telnet-session.test.ts`
- Test: `packages/client/tests/telnet-session.test.ts`

**Interfaces:**
- Consumes: `ClientEvent` (Task 12), the types of Task 13, `buildTerminalMessage`.
- Produces:

```ts
export class TelnetMessageBuilder {
  constructor(newId?: () => string, now?: () => string);
  /** Messages to emit before this event is acted on. A plain line is held until the next flush. */
  event(event: ClientEvent): SessionMessage[];
  /** Messages still held, at the end of a batch of events. */
  flush(): SessionMessage[];
  /** The player sent input: the prompt on screen can no longer be replaced. */
  inputSent(): void;
}

// TelnetSessionOptions gains:  markdown?: boolean;   // default false; passed to TelnetClient
// TelnetSessionEvents.onMessage becomes (message: SessionMessage) => void
```

  `TelnetSession.handle` keeps its guard and its order of effects, and gets its messages from the builder: for each event it emits `builder.event(event)`, then acts on `send`, `echo` and `bell` as today; after the last event it emits `builder.flush()`. The logic that today turns `line` and `prompt` events into terminal messages moves into the builder unchanged. Where the session cleared `promptId` after input it calls `builder.inputSent()`, and where it reset `promptId` for a new connection it makes a new builder.

  `onMessage` now receives other kinds of message. The two places that read `message.meta.terminal` without looking at `type` get a guard and no other change: the handler in `apps/website/src/pages/connect.astro` returns early unless `message.type === "terminal"`, and the `play` helper in `packages/e2e/protocol/telnet-session.test.ts` does the same.

  Markdown rules for the builder:
  - Consecutive `markdown-line` events of one message, within one batch, become one envelope: `type: "narrative"`, `muddown` the lines joined with `\n`, `meta.styles` one array per line and left out when every array is empty. At most 200 lines per envelope.
  - The first envelope of a message carries `meta.mark` and `meta.table` as they stand when it is built. Every later envelope of that message carries `meta.continues` with the first envelope's id, and no mark or hints.
  - Anything else to emit (a plain line, a prompt, an update) flushes the lines held.
  - `markdown-change`: when the message has no envelope yet, a `mark` changes what its first envelope will carry and `check`/`uncheck` are dropped. Otherwise the lines held are flushed and an `update` is emitted with `target` the first envelope's id and `check`/`uncheck` as one-element arrays. A message that closes with no lines produces nothing, and a later change for it is dropped.
  - The builder holds state for the open message and for at most 64 named ones.

- [ ] **Step 1: Write the failing test** `telnet-messages.test.ts`, with a helper `messages(...batches: string[])` that feeds each string as one `receive` to a `TelnetClient({ …, markdown: true })`, passes each batch's events through `event` then `flush`, and returns everything emitted; ids come from a counter (`"m1"`, `"m2"`, …):

```ts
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
it("puts a prompt between two parts as a terminal message", () => { /* `${ON}- a\n> ` IAC GA `  more\n${OFF}` → narrative m1, terminal prompt m2, narrative m3 continues m1 */ });
it("emits an update after the lines that came before it", () => {     // task-change-open-message
  const out = messages(`\x1b]67;1;id=c\x1b\\- [ ] feed\n\x1b]67;2;id=c:check=2\x1b\\- [ ] water\n\x1b]67;2;id=c:check=1:mark=ok\x1b\\${OFF}`);
  expect(out.map((m) => m.type)).toEqual(["narrative", "update", "narrative", "update"]);
  expect(out[1]).toMatchObject({ muddown: "", meta: { update: { target: "m1", check: [2] } } });
  expect(out[3]).toMatchObject({ meta: { update: { target: "m1", check: [1], mark: "ok" } } });
});
it("lets a change before the first line set the mark the message arrives with", () => { /* on id=a mark=busy, change mark=ok, then a line → one narrative with mark "ok", no update */ });
it("emits nothing for a message with no lines, and drops a change for it", () => {});
it("leaves styles out when no line has a range", () => {});
it("never puts more than 200 lines in a message", () => { /* 450 Markdown lines in one batch → 200, 200, 50; the second and third continue the first */ });
it("builds terminal messages exactly as before", () => { /* plain lines and a replaced prompt with markdown left off: same messages as project 1's tests expect */ });
```

- [ ] **Step 2: Run.** Expected: FAIL, `TelnetMessageBuilder` not found.
- [ ] **Step 3: Implement** the builder, then change `TelnetSession` to use it.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS, with every existing case in `packages/client/tests/telnet-session.test.ts` unchanged and green.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(client): narrative and update messages from a telnet game's Markdown"`

### Task 15: The drawing layer

**Files:**
- Create: `packages/client/src/markdown-html.ts`, `packages/client/tests/markdown-html.test.ts`
- Modify: `packages/client/src/text-runs.ts`, `packages/client/src/index.ts`, `packages/client/package.json` (add `"@muddown/parser": "*"`)

**Interfaces:**
- Consumes: `LineReader`, `ReadResult` (Layer 1); `escapeHtml`; the class and colour logic of `renderRun` in `text-runs.ts`, moved into an exported `styleAttributes(style: TextStyle): { classes: string[]; styles: string[] }` that `renderRun` then uses.
- Produces:

```ts
export type DrawStep =
  | { op: "open"; tag: string; attrs?: Record<string, string> }   // open a container inside the current one
  | { op: "close" }                                               // close the innermost open container
  | { op: "leaf"; html: string }                                  // a complete element, added to the current container
  | { op: "drop" };                                               // remove the leaf added last

export type LinkPolicy = "muddown" | "none";
export interface DrawerOptions { links: LinkPolicy; table?: TableHints }

export class MarkdownDrawer {
  constructor(options: DrawerOptions);
  /** Steps that draw these lines after everything drawn so far. */
  add(result: ReadResult): DrawStep[];
  /** The next lines go into a new, empty block: nothing is open there. */
  newBlock(): void;
  /** Tasks drawn so far. */
  readonly tasks: number;
}

/** The HTML the steps build; containers still open are closed. */
export function stepsToHtml(steps: DrawStep[]): string;

/** Draw one whole message: remove container fence lines, read every line, end, draw. */
export function renderMarkdownMessage(muddown: string, options?: { links?: LinkPolicy; styles?: StyleRange[][]; table?: TableHints }): string;   // styles[i] belongs to line i of muddown as given

/** A mark the page may draw: one of MARK_NAMES or six hexadecimal digits. */
export function validMark(value: unknown): MessageMark | undefined;
```

  The HTML contract. Every line record draws exactly one element that carries the class `md-line`, except a table header whose cells are all empty, which draws nothing.

| Record | Drawn as |
|--------|----------|
| `paragraph` | `<p class="md-line">` |
| `blank` | `<div class="md-line md-blank"></div>` |
| `heading` | `<hN class="md-line">` at the level sent |
| `rule` | `<hr class="md-line">` |
| `item` | container `<li>` (`value="N"` when ordered; `class="md-task" data-task="K"` for the K-th task of the message) holding `<span class="md-line md-item-text">`; a task's span starts with `<span class="md-box" role="img" data-state="open\|done" aria-label="not done\|done"></span>` |
| `continuation` | `<p class="md-line md-continuation">` inside the open `<li>` |
| list depth | containers `<ul>` or `<ol>`, one per level, a deeper list inside the open `<li>` |
| `quote` depth | containers `<blockquote>`, one per level |
| `code` | container `<pre class="md-code">` (`data-language` when given), opened at a line with `first`, each line `<div class="md-line md-code-line">` (an empty line holds `<br>`) |
| `tableHeader` | containers `<table class="md-table">` (`data-grid`, `data-stripes` from the hints) then `<thead>`, leaf `<tr class="md-line">` of `<th scope="col">`, then container `<tbody>` |
| `tableRow` | `<tr class="md-line">` of `<td>`; with `rowHeaders` the first cell is `<th scope="row">`. A cell in an aligned column has the class `md-left`, `md-center` or `md-right` |
| `summary` | container `<details class="md-section">` (`open` when asked) holding `<summary class="md-line">`; an empty summary shows the text `Details` |
| `section` depth | one `<details>` per level, outside any quote or list |

  Inline: `<strong>`, `<em>`, `<del>`, `<code>`; a span's `style` as a `<span>` with the classes and styles of `styleAttributes`; `style.link` is never drawn. A link under `"muddown"`: a destination `scheme:target` with scheme `cmd`, `go`, `item`, `npc`, `player` or `help` is `<a href="#" class="game-link" data-scheme="…" data-target="…">`; `http://` or `https://` is `<a href="…" rel="noopener noreferrer">`; a destination that starts with `/` and not `//` is `<a href="…">`; a title becomes `title="…"`. Any other destination, and every destination under `"none"`, draws the link's text and nothing else.

  How `add` finds its steps: each record has a path of containers (sections, then quotes, then lists and the open item, then a table or code block). Compare it with the path that is open, close what differs from the innermost outwards, then open what is missing. `replacesLast` emits `drop` and then draws the replacement.

  After `newBlock()` nothing is open, so the next record's whole path is opened again. A container that was already open before the new block is drawn in a continuing form that never hides text: a section as `<div class="md-section-rest">`, a quote as `<blockquote>`, a list as its `<ul>` or `<ol>`, an item that was already open as `<li class="md-continued">`, a table as `<table class="md-table">` with its hints and `<tbody>` and no header, a code block as `<pre class="md-code">`. A replacement that arrives first in a new block drops nothing: a header starts a whole table there, and a summary is drawn as a paragraph.

- [ ] **Step 1: Write the failing test** `markdown-html.test.ts`. Use `html(markdown, options?)` = `renderMarkdownMessage(markdown, options)`:

```ts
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
it("makes MUDdown's links live under the muddown policy", () => {
  expect(html("[open chest](<cmd:open chest>)", { links: "muddown" })).toBe('<p class="md-line"><a href="#" class="game-link" data-scheme="cmd" data-target="open chest">open chest</a></p>');
  expect(html('[site](https://example.com "A title")', { links: "muddown" })).toBe('<p class="md-line"><a href="https://example.com" rel="noopener noreferrer" title="A title">site</a></p>');
  expect(html("[home](/play)", { links: "muddown" })).toContain('<a href="/play">');
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "//evil.example", "send:look", "local:"]) expect(html(`[x](${bad})`, { links: "muddown" })).toBe('<p class="md-line">x</p>');
});
it("makes nothing live under the none policy", () => {
  for (const line of ["[x](cmd:look)", "[x](<cmd:drop all>)", "[x](https://example.com)", "<https://example.com>", "https://example.com", "![alt](https://example.com/a.png)"]) {
    expect(html(line, { links: "none" })).not.toMatch(/<a |href/);
  }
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
it("leaves out a table hint it does not know", () => {
  expect(html("| a |\n|---|", { table: { grid: "bogus" as "rows" } })).not.toContain("data-grid");
});
it("draws only <details>, </details> and <summary> lines as elements", () => {
  expect(html("<details onclick=x>\n<b>bold</b>\n</details>")).not.toMatch(/<details|<b>/);
});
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
it("reopens what a line needs in a new block, and drops nothing there", () => {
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
it("opens only what the next line needs in a new block", () => {
  const reader = new LineReader();
  const drawer = new MarkdownDrawer({ links: "none" });
  for (const text of ["| a |", "|---|", "| 1 |"]) drawer.add(reader.line(text));
  reader.prompt();
  drawer.newBlock();
  expect(stepsToHtml(drawer.add(reader.line("| 2 |")))).toBe('<p class="md-line">| 2 |</p>');
});
it("draws one md-line element for each record", () => {
  // For every vector the reader can run alone: the count of `md-line` in the HTML equals the number of
  // records, less the table headers whose cells are all empty.
});
it("accepts only a named mark or six hexadecimal digits", () => {
  expect(["ok", "busy", "ff8800", "FF8800"].map(validMark)).toEqual(["ok", "busy", "ff8800", "FF8800"]);
  expect(['ok" onload="x', "none", "fff", "#ff8800", 7, undefined].map(validMark)).toEqual(Array(6).fill(undefined));
});
```

- [ ] **Step 2: Run.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `renderMarkdownMessage` removes container fence lines (the three patterns at the top of today's `renderMuddown`) rather than blanking them, and defaults `links` to `"none"`. Attribute values a message supplies (`data-grid`, `data-stripes`, `data-language`, `title`, `href`, `data-target`) are written only after checking them against their allowed values or escaping them. Add `"@muddown/client#test"` to `turbo.json` with the same inputs as Task 12's entry.
- [ ] **Step 4: Run** `npx turbo run test --filter=@muddown/client`. Expected: PASS. `renderMuddown` is untouched.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(client): draw Markdown line records as HTML steps"`

### Task 16: The transcript, and all 237 vectors

**Files:**
- Create: `packages/client/src/markdown-transcript.ts`, `packages/client/tests/markdown-transcript.test.ts`, `packages/client/tests/markdown-vectors.test.ts`
- Modify: `packages/client/src/index.ts`

**Interfaces:**
- Consumes: `LineReader`, `MarkdownDrawer`, `validMark`, `TelnetMessageBuilder`, the message types.
- Produces:

```ts
export interface MarkdownPart {
  message: string;            // id of the message's first envelope
  first: boolean;             // this is the message's first part
  sameBlock: boolean;         // nothing was shown since the part before it: add to that part's block
  steps: DrawStep[];
  results: ReadResult[];      // what the reader returned, line by line
  mark?: MessageMark;         // first part only; validated
}
export interface MarkdownChange { message: string; mark?: MessageMark | "none"; tasks: Array<{ task: number; done: boolean }> }

export class MarkdownTranscript {
  constructor(options: { links: LinkPolicy });
  /** A narrative message from a telnet game. */
  part(message: ServerMessage): MarkdownPart;
  /** Something else was shown in the output. A prompt also ends a table. */
  shown(what: "prompt" | "other"): void;
  /** Null when the target is not known. `tasks` holds only tasks the message has. */
  change(update: UpdateMessage): MarkdownChange | null;
  /** The page no longer shows this message. */
  forget(message: string): void;
}
```

  A message without `meta.continues`, or one that continues anything but the message the transcript is on, starts a new reader and drawer (the reader's `end()` is called on the old one). A continuing part goes to a new block (`drawer.newBlock()`, `sameBlock: false`) when something was shown since the part before it, or when it would take its block past `MAX_BLOCK_LINES = 1000` lines; this keeps one block from holding more than the page can trim. The transcript knows each message's task count until `forget`.

- [ ] **Step 1: Write the failing tests.** `markdown-transcript.test.ts`:

```ts
const narrative = (id: string, muddown: string, meta: ServerMessage["meta"] = {}): ServerMessage => ({ v: 1, id, type: "narrative", timestamp: "t", muddown, meta });
const update = (target: string, change: object): UpdateMessage => ({ v: 1, id: "u", type: "update", timestamp: "t", muddown: "", meta: { update: { target, ...change } } });

it("adds a continuing part to the same block when nothing was shown between", () => {
  const t = new MarkdownTranscript({ links: "none" });
  expect(t.part(narrative("m1", "| a |\n|---|", { mark: "busy" }))).toMatchObject({ message: "m1", first: true, sameBlock: false, mark: "busy" });
  const next = t.part(narrative("m2", "| 1 |", { continues: "m1" }));
  expect(next).toMatchObject({ message: "m1", first: false, sameBlock: true });
  expect(next.steps).toEqual([{ op: "leaf", html: '<tr class="md-line"><td>1</td></tr>' }]);
});
it("starts a new block after a prompt and ends the table", () => {
  const t = new MarkdownTranscript({ links: "none" });
  t.part(narrative("m1", "- a\n| h |\n|---|"));
  t.shown("prompt");
  expect(stepsToHtml(t.part(narrative("m2", "| 1 |", { continues: "m1" })).steps)).toBe('<p class="md-line">| 1 |</p>');
});
it("keeps a table across something that is not a prompt, in a new block", () => {
  const t = new MarkdownTranscript({ links: "none" });
  t.part(narrative("m1", "| h |\n|---|"));
  t.shown("other");
  const next = t.part(narrative("m2", "| 1 |", { continues: "m1" }));
  expect(next.sameBlock).toBe(false);
  expect(stepsToHtml(next.steps)).toBe('<table class="md-table"><tbody><tr class="md-line"><td>1</td></tr></tbody></table>');
});
it("starts a new block when one would pass 1,000 lines", () => {
  const t = new MarkdownTranscript({ links: "none" });
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
  t.part(narrative("m1", lines(200)));
  const parts = ["m2", "m3", "m4", "m5", "m6"].map((id) => t.part(narrative(id, lines(200), { continues: "m1" })));
  expect(parts.map((part) => part.sameBlock)).toEqual([true, true, true, true, false]);
});
it("drops an invalid mark", () => { expect(new MarkdownTranscript({ links: "none" }).part(narrative("m1", "x", { mark: 'ok"><script>' }))).not.toHaveProperty("mark"); });
it("reports only the tasks a message has", () => {
  const t = new MarkdownTranscript({ links: "none" });
  t.part(narrative("m1", "- [ ] one\n- [x] two"));
  expect(t.change(update("m1", { check: [1, 3], uncheck: [2], mark: "ok" }))).toEqual({ message: "m1", mark: "ok", tasks: [{ task: 1, done: true }, { task: 2, done: false }] });
});
it("knows nothing of an unknown or forgotten message", () => {
  const t = new MarkdownTranscript({ links: "none" });
  t.part(narrative("m1", "- [ ] one"));
  t.forget("m1");
  expect(t.change(update("m1", { check: [1] }))).toBeNull();
  expect(t.change(update("nope", { mark: "ok" }))).toBeNull();
});
it("counts tasks across the parts of a message", () => { /* m1 "- [ ] a", m2 continues with "- [ ] b": check [2] is reported; data-task="2" is in m2's steps */ });
```

  `markdown-vectors.test.ts`: for each of the 237 vectors, feed the input to `TelnetClient({ …, markdown: true })` as Task 12 does, one `receive` per input item; pass each batch through a `TelnetMessageBuilder` and each message to a `MarkdownTranscript({ links: "none" })`:
  - a terminal message adds `toVectorPlain(runs)` for each of its lines (a message with `replaces` takes the place of the lines it replaces) and calls `shown("prompt")` when it is a prompt;
  - a narrative message adds its `results` (applying `replacesLast`) as lines of that message;
  - an update applies `change(...)`'s `tasks` to the `task` field of that message's task lines.

  A line's `message` index: the client events give the order of messages that have lines (`markdown-line` events' `message` numbers, in first-seen order); the n-th narrative message without `continues` is the n-th of them. Expect the lines, through `toVectorLine`, to equal the vector's `lines`.

- [ ] **Step 2: Run.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS, with 237 cases in `packages/client/tests/markdown-vectors.test.ts`.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(client): Markdown transcript, checked against the standard's vectors"`

---

## Layer 4 — The connect page (branch `markdown/connect`)

Read the design's "Layer 4 — The pages" and the `telnet-client` and `e2e-harness` skills before Task 17. Load the `frontend-design` skill before writing styles.

### Task 17: A stub game that sends Markdown, and the protocol suite

**Files:**
- Modify: `packages/harness/src/telnet-scripts.ts`, `packages/harness/src/index.ts`
- Create: `packages/e2e/protocol/telnet-markdown.test.ts`

**Interfaces:**
- Produces in `telnet-scripts.ts`:

```ts
/** Negotiation that asks for the MARKDOWN user variable and expects `value` back, then the steps given. */
export function markdownScript(steps: StubStep[], value?: "0" | "1"): StubStep[];   // value defaults to "1"
export const MD_ON: string;                    // ESC ] 67 ; 1 ESC \
export const MD_OFF: string;                   // ESC ] 67 ; 0 ESC \
export function mdOn(parameters: string): string;      // ESC ] 67 ; 1 ; parameters ESC \
export function mdChange(parameters: string): string;  // ESC ] 67 ; 2 ; parameters ESC \
```

  `markdownScript` sends `IAC DO NEW-ENVIRON`, expects `IAC WILL NEW-ENVIRON`, sends `IAC SB NEW-ENVIRON SEND USERVAR "MARKDOWN" IAC SE`, and expects `IAC SB NEW-ENVIRON IS USERVAR "MARKDOWN" VALUE value IAC SE`. All text in scripts is invented.

- [ ] **Step 1: Write the failing test** `telnet-markdown.test.ts`, modelled on `telnet-session.test.ts` in the same directory (same `play` helper shape, collecting every `SessionMessage`):

```ts
it("reports MARKDOWN 1 when asked and emits narrative and update messages", async () => {
  // script: markdownScript([{ send: mdOn("id=job:mark=busy") + "## Forge\r\n- [ ] heat the steel\r\n" + MD_OFF + "plain\r\n" }, { wait: 50 }, { send: mdChange("id=job:check=1:mark=ok") }])
  // session options: markdown: true
  // expect, in order: narrative { muddown: "## Forge\n- [ ] heat the steel", meta.mark "busy" }, terminal "plain", update { target: <narrative id>, check: [1], mark: "ok" }
  // expect stub.problems() toEqual []
});
it("reports MARKDOWN 0 and shows Markdown lines as plain text when the option is off", async () => {
  // script: markdownScript([{ send: MD_ON + "# Title\r\n" + MD_OFF }], "0"); session without markdown
  // expect one terminal message whose line is "# Title"; no narrative message
});
```

- [ ] **Step 2: Run.** `npx vitest run protocol/telnet-markdown.test.ts` in `packages/e2e`. Expected: FAIL, `markdownScript` not exported.
- [ ] **Step 3: Implement** the script helpers.
- [ ] **Step 4: Run** `npx turbo run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "test(harness): stub game scripts that send Markdown"`

### Task 18: Drawing Markdown on `/connect`

**Files:**
- Create: `apps/website/src/lib/markdown-dom.ts`, `packages/e2e/browser/connect-markdown.spec.ts`
- Modify: `apps/website/src/pages/connect.astro`, `apps/website/src/styles/global.css`, `apps/website/src/lib/connect.ts`

**Interfaces:**
- Consumes: `MarkdownTranscript`, `DrawStep`, `TelnetSession` with `markdown: true`.
- Produces in `markdown-dom.ts`:

```ts
/** The elements a block has open, innermost last. */
export interface BlockCursor { root: HTMLElement; open: HTMLElement[] }
export function applySteps(cursor: BlockCursor, steps: DrawStep[]): void;
```

  `open` creates the element with `document.createElement` and sets each attribute with `setAttribute`; `leaf` uses `insertAdjacentHTML("beforeend", …)` on the innermost open element; `close` pops; `drop` removes the innermost open element's last child.

  The page:
  - starts the session with `markdown: true`;
  - for a narrative message asks the transcript for its part. A first part, or a part with `sameBlock: false`, gets a new `<div class="md-block" data-id="…">` holding `<div class="md-body">`; its cursor is kept in a second map, `cursors`, under the message id (`part.message`), replacing the cursor of an earlier block of the same message. A `sameBlock` part applies its steps to the kept cursor;
  - calls `transcript.shown("prompt")` when it shows a prompt, and `transcript.shown("other")` when it shows a plain line, a notice or the player's echo;
  - counts scrollback as elements with the class `term-line` or `md-line`, and when it removes the block a cursor's `root` is in, deletes that cursor and calls `transcript.forget(id)`;
  - ignores `update` messages (Task 19 handles them).

  The look (design, "Layer 4"; the owner chose the reading font with sized headings): inside `.md-body`, paragraphs, lists and tables use `var(--font-body)`; headings are 2, 1.5, 1.25, 1, 0.875 and 0.85 times the body size; `code`, `.md-code` and everything outside `.md-block` stay `var(--font-mono)`; `.md-code` keeps its spacing (`white-space: pre`) and scrolls sideways within itself; `.md-blank` is 0.6em tall. Colour a game sent (`fg-N`, inline `color`) wins over these rules. Table `data-grid` (`none`, `rows`, `cols`, `all`) and `data-stripes="rows"` are drawn with lines and shading mixed from `--text` and `--bg-surface` that reach 3:1 against the background; a table with no hint uses `rows`. A folded section's summary is the browser's own `<summary>` (a Tab stop, Enter and Space toggle it). `#connect-output` gains a left gutter of 1.25rem that is always there, so text does not move when the first mark arrives.

- [ ] **Step 1: Write the failing browser tests** in `connect-markdown.spec.ts`, each starting a stub with `markdownScript([...])` and using `connectTo` as `connect.spec.ts` does. Test text is invented. One test each:
  1. **A heading, a nested list, a code block.** `getByRole("heading", { level: 2, name: "The Forge" })` is visible inside the log; the nested item is in a `ul ul`; the code line's text content keeps its four leading spaces and its `font-family` is the mono stack while the paragraph's is not.
  2. **A table with hints.** `mdOn("grid=all:stripes=rows:rowheaders=1")`: `getByRole("columnheader", { name: "Item" })` and `getByRole("rowheader", { name: "sword" })` exist; the table has `data-grid="all"`.
  3. **A section, by keyboard.** The paragraph inside is not visible; focus the summary with the keyboard, press Enter, it is visible; press Space, it is hidden; its text is still in the page (`toHaveCount(1)`).
  4. **A table that arrives in two pieces.** Header, delimiter and one row, `{ wait: 100 }`, then a second row: there is one `table` and it has two body rows.
  5. **A prompt in the middle of a list.** Two items, then `> ` with `IAC GA`, then an indented continuation line and a third item: all four texts are visible, in that order, and the prompt is between them; the continuation is inside an `li`.
  6. **A hostile message.** `[drop](<cmd:drop all>)`, `[look](cmd:look)`, `[x](javascript:alert(1))`, `<script>window.__x = 1</script>`, `<img src=x onerror="window.__x = 1">`, an unclosed fence, then `MD_OFF` and a plain line: the log holds no `a`, `script` or `img` element; `window.__x` is undefined; the text `cmd:` does not appear but `drop` and `look` do; the plain line after the message is a `.term-line`.
  7. **Markdown off.** A plain line with `**stars**` sent with no on sequence shows the stars.
  8. **Scrollback.** A message of 5,200 one-line paragraphs: the count of `.md-line, .term-line` in the log is at most 5,000 and the last paragraph is visible.

- [ ] **Step 2: Run.** `npx playwright test connect-markdown` in `packages/e2e`. Expected: FAIL (the page reports `MARKDOWN` as `0` and shows the source as plain text).
- [ ] **Step 3: Implement** `markdown-dom.ts`, the page changes and the styles.
- [ ] **Step 4: Run** `npx turbo run test:browser`. Expected: PASS, every case in `connect.spec.ts` included.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(website): draw a telnet game's Markdown on the connect page"`

### Task 19: Marks, changes and tasks on `/connect`

**Files:**
- Modify: `apps/website/src/pages/connect.astro`, `apps/website/src/styles/global.css`, `packages/e2e/browser/connect-markdown.spec.ts`

**Interfaces:**
- Consumes: `MarkdownPart.mark`, `MarkdownTranscript.change`, the blocks of Task 18.
- Produces: a marked message's first block has `data-mark` and, as its first child, `<span class="md-mark" role="img" aria-label="Status: busy" title="busy">` placed in the gutter beside the first line. A hex mark has `data-mark="custom"`, `style="--mark: #RRGGBB"` and the label `Status: marked`. Colours: `--mark-neutral`, `--mark-ok`, `--mark-info`, `--mark-warn`, `--mark-error`, `--mark-busy`, set beside the site's other variables. `busy` is a ring and pulses; under `prefers-reduced-motion: reduce` it does not move. A marked block that directly follows a marked block is joined to it by a line in the gutter (`.md-block[data-mark] + .md-block[data-mark]::before`). The page has `<div id="connect-announce" class="visually-hidden" role="status"></div>` outside the log.

  An `update`: ask the transcript; null, or no block for the message, does nothing. A `mark` changes `data-mark`, the label and the title of the existing `.md-mark` (or adds or removes it for a message that had none or gets `none`) and touches nothing else. Each task in `tasks` sets `data-state` and `aria-label` on the `.md-box` inside `[data-task="N"]` within that message's blocks, then sets the announcer's text to `Task done: <task text>` or `Task not done: <task text>`. A click on a box does nothing.

- [ ] **Step 1: Write the failing browser tests**, added to `connect-markdown.spec.ts`:
  9. **A mark that changes.** `mdOn("id=job:mark=busy")`, a line, `MD_OFF`, `{ wait: 100 }`, `mdChange("id=job:mark=error")`: `getByRole("img", { name: "Status: busy" })` appears, then is replaced by `Status: error`; the block element is the same node before and after (compare a handle), and its text is unchanged.
  10. **A task that is ticked.** Two tasks; after `mdChange("id=c:check=1")` the first box's label is `done`, the second's is `not done`, and `#connect-announce` has the text `Task done: feed the cat`. Clicking the second box changes nothing and sends nothing (`stub.received()` gains no bytes).
  11. **Marks joined, and broken.** Three marked messages, a plain line, one more marked message: the second and third blocks match `.md-block[data-mark] + .md-block[data-mark]`; the fourth marked block does not.
  12. **Changes for things that are gone.** `mdChange("id=nope:mark=ok")`, `mdChange("id=c:check=9")`, and a change for a message pushed out of scrollback by 5,200 later lines: no page error (`page.on("pageerror")` collects none) and no `.md-mark` is added.
  13. **A mark never shifts text.** The left edge (`getBoundingClientRect().x`) of a plain line is the same before and after the first marked message arrives.
  14. **Roles and names.** The log is still `role="log"`; `.md-mark` has no text content; under `page.emulateMedia({ reducedMotion: "reduce" })` the busy mark's computed `animation-name` is `none`.

- [ ] **Step 2: Run.** `npx playwright test connect-markdown` in `packages/e2e`. Expected: cases 9 to 14 FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(website): message marks and task changes on the connect page"`

---

## Layer 5 — MUDdown's own markup becomes the dialect (branch `markdown/dialect`)

This layer's pull request waits for a desktop release that contains Layer 0 (design, "Rollout"). Its three code tasks must land together: each alone draws rooms or links wrongly.

### Task 20: Unwrap paragraphs in room files

**Files:**
- Modify: `packages/server/tests/world-integrity.test.ts`, the 24 room files it then names under `packages/server/world/` and `packages/e2e/world/`

**Interfaces:**
- Consumes: `LineReader` from `@muddown/parser` (already a dependency of the server).
- Produces: a world rule — in a room file's body, no `paragraph` line directly follows a `paragraph` line with the same `quote` and `section`. Paragraphs are separated by a blank line.

- [ ] **Step 1: Write the failing test** inside the existing per-world `describe` in `world-integrity.test.ts`: for every room file, read the body (after the frontmatter, container fence lines removed) line by line with a `LineReader` and collect `file:line` for each paragraph that directly follows a paragraph. Expect the list to be empty, with the list in the failure message.
- [ ] **Step 2: Run.** `npx vitest run tests/world-integrity.test.ts` in `packages/server`. Expected: FAIL, naming the wrapped lines (the design counted 65 in 24 files across the two worlds).
- [ ] **Step 3: Join the wrapped lines** in those files: each run of wrapped lines becomes one line, joined with single spaces. Change nothing else in a file. The world hook reruns this test after each edit and reports the files still to do; that is expected until the last one.
- [ ] **Step 4: Read each changed room once more through the reader** (a throwaway script in the scratchpad, not committed) and list every `item`, `heading`, `rule`, `tableRow` and `code` record. Compare the list with `git diff`: joining must not have created or removed any. Report the list's size before and after.
- [ ] **Step 5: Run** `npx turbo run test test:e2e test:browser`, then the `world-validator` subagent. Expected: PASS and no findings. Today's renderer joined these lines anyway, so `/play` looks the same.
- [ ] **Step 6: Commit.** `git commit -s -m "content: one line for each paragraph in room files"`

### Task 21: Write command links in the standard's form

**Files:**
- Modify: `packages/server/src/helpers.ts` (`escapeMarkdownLinkDest`), `packages/server/src/index.ts` (lines 1385, 1388, 1425, 1605), the 15 room files under `packages/server/world/northkeep/` that hold a game link whose target has a space, `packages/server/tests/world-integrity.test.ts`
- Test: `packages/server/tests/helpers-sanitize.test.ts`, `packages/e2e/protocol/talk.test.ts`, `packages/e2e/protocol/combat.test.ts`

**Interfaces:**
- Produces in `helpers.ts`, replacing `escapeMarkdownLinkDest`:

```ts
/** A link destination in the dialect's form: line breaks, `<`, `>` and `\` removed; between `<` and `>` when it holds a space or a parenthesis. */
export function linkDest(dest: string): string;
```

- Produces: a world rule — no room file holds a game link whose target has a space outside angle brackets.

- [ ] **Step 1: Write the failing tests.**

```ts
// helpers-sanitize.test.ts (replace the escapeMarkdownLinkDest cases)
expect(linkDest("cmd:look")).toBe("cmd:look");
expect(linkDest("cmd:talk crier end")).toBe("<cmd:talk crier end>");
expect(linkDest("cmd:talk crier Why (really)?")).toBe("<cmd:talk crier Why (really)?>");
expect(linkDest("cmd:talk crier a > b < c \\ d\r\ne")).toBe("<cmd:talk crier a  b  c  de>");
```

  In `world-integrity.test.ts`: no room body matches `/\]\((cmd|go|item|npc|player|help):[^)<>]* [^)]*\)/`. In `talk.test.ts` and `combat.test.ts`, change the expected link strings to the new form (`(<cmd:talk … >)`, `(<cmd:attack … >)`), and add to each: `extractLinks(message.muddown)` holds a link with scheme `cmd` and the same target as before.

- [ ] **Step 2: Run** the three server test files and the two protocol files. Expected: FAIL (old strings; 15 files named).
- [ ] **Step 3: Implement** `linkDest`, use it at the four sites (the Attack link passes the whole destination, `cmd:attack <id>`, through it), and rewrite the links in the 15 room files as `[label](<cmd:…>)`.
- [ ] **Step 4: Check text the server builds, against the standard's "Differences from a Stock Parser".** Read every string `packages/server/src/index.ts`, `helpers.ts` and `hooks.ts` build for a `muddown` field, and the prompts in `packages/server/src/llm.ts` that ask a model for room text or dialogue. Look for: a table with no delimiter row (start with `buildHelpTable` in `helpers.ts`), a paragraph that relies on lines being joined, a link whose destination has a space, lazy continuation under a list item or quote, and text that depends on raw HTML or entities. Fix each with a test beside the code's existing tests, and list what was found in the report.
- [ ] **Step 5: Run** `npx turbo run test test:e2e test:browser` and the `world-validator` subagent. Expected: PASS (every reader has accepted this form since Layer 0).
- [ ] **Step 6: Commit.** `git commit -s -m "feat(server): write command links in the Markdown Text form"`

### Task 22: `renderMuddown` on the line reader

**Files:**
- Modify: `packages/client/src/renderer.ts`, `packages/client/src/index.ts`, `packages/client/tests/renderer.test.ts`, `apps/website/src/styles/global.css` (`#game-output` rules), `apps/desktop/src/styles.css`, one room in `packages/e2e/world/`
- Create: `packages/e2e/browser/play-markdown.spec.ts`

**Interfaces:**
- Consumes: `renderMarkdownMessage` (Task 15).
- Produces: `renderMuddown(muddown: string): string` returns `renderMarkdownMessage(muddown, { links: "muddown" })`. `inlineFormat` and the old line loop are deleted, with `inlineFormat`'s export. `escapeHtml` stays where it is.

- [ ] **Step 1: Write the failing tests.** In `renderer.test.ts`, delete the `inlineFormat` block and rewrite the `renderMuddown` block against the new output:

```ts
it("strips container fences and reads the dialect", () => {
  expect(renderMuddown(':::room{id="x"}\n# Hall\nA cold room.\n\n## Exits\n- [North](go:north)\n:::')).toBe(
    '<h1 class="md-line">Hall</h1><p class="md-line">A cold room.</p><div class="md-line md-blank"></div><h2 class="md-line">Exits</h2>' +
    '<ul><li><span class="md-line md-item-text"><a href="#" class="game-link" data-scheme="go" data-target="north">North</a></span></li></ul>');
});
it("draws two lines of text as two paragraphs", () => { expect(renderMuddown("one\ntwo")).toBe('<p class="md-line">one</p><p class="md-line">two</p>'); });
it("makes a command with a space a link only between angle brackets", () => {
  expect(renderMuddown("[open](<cmd:open chest>)")).toContain('data-target="open chest"');
  expect(renderMuddown("[open](cmd:open chest)")).not.toContain("<a");
});
it("keeps the six game schemes, web links and site paths live, and nothing else", () => { /* as Task 15's muddown-policy case, through renderMuddown */ });
it("handles empty input", () => { expect(renderMuddown("")).toBe(""); });
```

  `play-markdown.spec.ts`: add a fenced code block and a nested list to one room of the fixture world, then, as a guest in that room: the code block is a `pre` whose text keeps its spacing; the nested item is in a `ul ul`; a room exit link still moves the player; in a dialogue, clicking a response sends its command (the next dialogue message arrives); in a fight, clicking `Attack` sends the attack (a combat message arrives). Use the helpers in `packages/e2e/browser/fixtures.ts`.

- [ ] **Step 2: Run** `npx vitest run tests/renderer.test.ts` in `packages/client` and `npx playwright test play-markdown` in `packages/e2e`. Expected: FAIL.
- [ ] **Step 3: Switch `renderMuddown`.** Then make `/play` look as it did: in `global.css`, `#game-output .md-blank` has no height; the existing `#game-output` rules for `p`, `h1`, `h2`, `ul`, `li`, `table`, `td` and `blockquote` keep applying (the elements are the same); add rules for what newly works — `ol`, a list inside a list, `.md-continuation`, `h3` to `h6`, `.md-code`, `del`, `th`, `.md-left`/`.md-center`/`.md-right`, `.md-section` and its `summary`, `.md-task` and `.md-box` — matching `/connect`'s where they exist. Copy the same additions into `apps/desktop/src/styles.css` under its `#game-output` rules.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS, the existing `/play` browser and ARIA suites included. `apps/website/src/pages/play.astro` is not edited: its roles (spec §8) stay.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(client): renderMuddown reads the Markdown Text dialect"`

### Task 23: The specification's dialect sections, and the skills' examples

**Files:**
- Modify: `packages/spec/SPECIFICATION.md`, `.github/skills/muddown-format/SKILL.md`, `.github/skills/room-creation/SKILL.md`, `.github/skills/npc-creation/SKILL.md`, `README.md`, `apps/website/src/pages/index.astro`

**Interfaces:**
- Produces: specification version `0.2.0-draft`.

- [ ] **Step 1: Rewrite §1 and §2's claim.** MUDdown's Markdown is the Markdown Text dialect, version 1, with container blocks and game link schemes added. Name the standard and where its pinned copy lives. Summarise what a writer most needs: every newline is a line break (one line for each paragraph, a blank line between paragraphs); what is left out (raw HTML, entities, setext headings, indented code, reference links); where it differs from a stock parser (no lazy continuation, a table needs its delimiter row, a destination ends at the first space). Do not copy the standard's rules.
- [ ] **Step 2: §4, §8, §10 and the version.** §4: a target with a space is written between angle brackets; change every example. §8: headings at the level sent, lists, tables with header cells, sections as a button with its state, marks with a name, task state in words. §10: place the new requirements in the three conformance levels — reading the dialect is Text; marks, table hints and updates are optional at every level. Set the version to `0.2.0-draft` wherever it appears.
- [ ] **Step 3: Change every example** in the three skills, `README.md` and `index.astro` that writes a game link with a space. Find them with: `grep -rnE "\]\((cmd|go|item|npc|player|help):[^)<]* [^)]*\)" .github README.md apps/website/src packages/spec`. Expected after the change: no output.
- [ ] **Step 4: Run the `spec-compliance` subagent** on the branch's diff, address what it reports, then run `npx turbo run build test`. Expected: PASS (the website builds the spec page from this file).
- [ ] **Step 5: Commit.** `git commit -s -m "docs(spec): MUDdown's Markdown is the Markdown Text dialect (0.2.0-draft)"`

### Task 24: Agent instructions, skills, project plan

**Files:**
- Modify: `AGENTS.md`, `.github/skills/telnet-client/SKILL.md`, `.github/skills/muddown-format/SKILL.md`, `.github/skills/room-creation/SKILL.md`, `.github/skills/testing/SKILL.md`, `PROJECT_PLAN.md`

- [ ] **Step 1: `AGENTS.md`.** Package table: `parser` reads the dialect a line at a time; `telnet` tracks Markdown messages; `client` gains the drawing layer and the transcript. Dependency graph: `client` → `parser`, `telnet`, `shared`. Skills table rows changed to match.
- [ ] **Step 2: Skills.** `telnet-client`: OSC 67 and the tracker, the capability option, a prompt being final while Markdown is on, the link policy (`"none"` for a telnet game, and why), where the vectors live and the three suites that run them, the `markdownScript` helpers. `muddown-format` and `room-creation`: one line for each paragraph, links between angle brackets, the two world rules. `testing`: the vector suites and what a new draft of the standard involves (replace the three files, run the suites).
- [ ] **Step 3: `PROJECT_PLAN.md`.** Mark Phase 12 project 2 done with a one-paragraph summary, and list what it deferred: clickable links from telnet games (project 3), the GMCP signal (project 4), a switch to turn Markdown off, the other three renderers (project 6).
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "docs: Markdown Text in agent instructions, skills and the project plan"`

### Task 25: Shipping (owner-gated)

Every step here needs the owner's go-ahead; none is run by an implementer on its own.

- [ ] **Step 1: Review each layer before the first push.** Run `/pr-review-toolkit:review-pr` on each branch, bottom to top, scoped to its own diff (`<parent>..<branch>`). Fix findings on the layer that introduced them, then `gh stack rebase --upstack`.
- [ ] **Step 2: Check the desktop app by hand.** Build it (`desktop-app` skill) from `markdown/dialect` and look at a room, a dialogue, the help table and a fight: links work, and code blocks, nested lists and tables are styled. Report what was seen.
- [ ] **Step 3: Ask the owner, then push and open the stack** (`stacked-prs` skill, Workflow B: the branches exist): `gh stack init` with the six branches bottom to top (`markdown/link-forms` was created from `markdown/design`, so the design, this plan and the standard's files ride in the bottom pull request, as project 1's did), `gh stack push --remote origin`, `gh stack submit --auto --open --remote origin`; fix titles and bodies with `gh pr edit`. The body of the `markdown/dialect` pull request says it must not merge before a desktop release that contains `markdown/link-forms`.
- [ ] **Step 4: Run `/code-review:code-review <PR>`** on each pull request, bottom to top.
- [ ] **Step 5: After `markdown/link-forms` merges,** the owner cuts a desktop release. After the whole stack merges, run the `wiki-sync` subagent and update the pages it names (developer pages only; player pages wait for the first listed game).
