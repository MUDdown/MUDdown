# Markdown Text in the Web Client — Design

**Project 2 of 6 in Phase 12: text a game marks as Markdown**

Date: 2026-12-07. Status: draft, awaiting the owner's approval.

## Intent

Project 1 let a player log on to a telnet game from `/connect` and play in coloured fixed-width text. This project is the next rung of the same ladder: when a game marks text as Markdown, the player sees headings, lists, tables, code blocks and folding sections where the markup was.

The markup is the draft standard **Markdown Text for MUDs** (version 1, draft of 1 December 2026), written by the owner. It defines one escape sequence (OSC 67), a capability a client reports (`MARKDOWN`), and a Markdown dialect read one line at a time. No client implements it yet. Mudlet's implementation is in progress, and MUDdown's web client would be among the first.

Project 1 chose one renderer for both kinds of game, at a cost it deferred to this project: MUDdown's own Markdown must become the same dialect, so that a message from a MUDdown server and a Markdown message from a telnet game are read by one parser and drawn by one piece of code.

The standard is the authority for everything about the dialect and the sequences. This document says how MUDdown adopts it, and does not restate it. Read the two together.

## Goals

- A telnet game that reports nothing new gets nothing new. A game that sends OSC 67 to a client reporting `MARKDOWN` gets everything in version 1 of the standard drawn on `/connect`.
- MUDdown's own markup is the dialect exactly, plus MUDdown's container blocks (`:::room{…}`) and game link schemes.
- One parser, checked against all 237 of the standard's test vectors.
- The web renderer (used by `/play`, `/connect` and the desktop app) draws from that parser's output.
- The MUDdown specification describes the dialect, terminal text, marks, table hints and the update message.

## Non-goals

- Clickable links from a telnet game. A Markdown link's destination is governed by the OSC 8 standard's capability variables, which are project 3. Until then every link from a telnet game shows as its text.
- A player switch to turn Markdown off. Nothing is stored yet, and the standard makes the switch optional.
- The GMCP capability signal (`Client.Markdown`). GMCP is project 4. NEW-ENVIRON alone satisfies the standard.
- The ANSI renderer (terminal app and telnet bridge), the mobile renderer and the Discord renderer. They keep their own Markdown readers until project 6 and the bridge track. The one exception is the form of a command link, below, which every reader must accept.
- MUDdown's own server sending marks, table hints or updates.
- Images, sound, and colouring code by language. The standard leaves all three out or optional.
- A features-page entry or navigation change. Those ride with the first listed game, as project 1 decided.

## Anti-goals

These would make the project a failure even if it passed its tests:

- Text from a game becoming live. No telnet game's text may become a working link, a script, or markup the standard does not define. This is project 1's rule, and Markdown multiplies the ways to break it.
- Text being dropped. A line the client cannot place is shown as a paragraph. Folded text stays in the page.
- A redraw that makes a screen reader repeat what it already read, or that unfolds or refolds a section the player set.
- Two dialects. If MUDdown's own messages are read by slightly different rules from a telnet game's, the project has missed its point.

## Constraints

- **The standard is a draft.** Its open questions include the dialect's name on the wire and the OSC number. The number 67, the variable name `MARKDOWN` and the version `1` each live in one constant.
- **Untrusted input.** Everything from project 1's `telnet-client` skill still applies: every piece of game text is escaped, and no HTML is built from it by concatenation without escaping.
- **No DOM in `packages/telnet`, `packages/parser` or the renderer in `packages/client`.** Mobile, the terminal app and the bridges import `packages/client`.
- **`renderMuddown(muddown: string): string` keeps its signature.** The desktop app calls it.
- **No new runtime dependency.** The parser is written by hand.
- **Accessibility (spec §8).** Colour and shape never carry meaning alone.
- **The standard's limits:** 8 levels of quote, 8 of list, 4 of section, 64 table columns, 8192 characters in a line, at least the 64 most recent message names kept. Beyond a limit, lines are shown as paragraphs.

## Approaches considered

### How MUDdown's own text relates to the dialect

The dialect makes every newline a line break. Room files hard-wrap their paragraphs, and today's renderer joins adjacent lines into one paragraph.

- **A. MUDdown's markup is the dialect exactly (chosen).** Wrapped paragraphs in content are unwrapped. One parser, no special cases.
- **B. One parser with a second mode** that joins lines for MUDdown's own messages. Content stays untouched, but MUDdown's Markdown is then only close to the standard.

The owner chose A.

### Command links whose command has a space

In the dialect a link's destination ends at the first space, so `[open chest](cmd:open chest)` is not a link. MUDdown writes that form in the specification's examples, in 15 room files, and in server code for dialogue choices and the combat Attack link.

- **A. Move MUDdown to the standard's form (chosen):** `[open chest](<cmd:open chest>)`. Content, server strings and examples change, and every reader accepts both forms before the server switches.
- **B. Let game-link destinations keep their spaces** as a MUDdown addition. Nothing in content changes, but a MUDdown message is then not valid in the dialect.

The owner chose A.

### A line shown after the quiet wait, while Markdown is on

Project 1 shows an unfinished line after 250 ms of quiet and replaces it when the rest arrives. The standard requires a server to mark its prompts while Markdown is on, and allows a client to treat a line shown after a wait as a prompt.

- **A. Take that allowance (chosen).** While Markdown is on, what was shown stays a prompt, and the text that arrives afterwards is a line of its own. A line split by a network stall draws in two pieces.
- **B. Keep project 1's replacement.** A stalled line draws correctly, but a game that does not mark its prompts gets block quotes from every `>` prompt, and a Markdown message would need a way to replace a prompt.

The owner chose A.

### Whether marks and changes are part of MUDdown's wire protocol

- **A. In the specification now (chosen).** A message may carry a mark and table hints, and a new update message changes a mark or ticks a task. MUDdown's own server sends none of it in this project.
- **B. Telnet side only.** They stay internal to the client.

The owner chose A, because the telnet session needs the shape anyway.

### How Markdown looks on `/connect`

Three mockups were shown: the reading font with sized headings and marks in a gutter; everything on the fixed-width grid; each message in a panel.

The owner chose the first. It is the standard's "rich view".

### How the parser is built

- **A. A hand-written line parser (chosen).** It follows the standard's line rules directly and produces the same shape the test vectors describe.
- **B. Build on `marked`.** Less new code for emphasis and tables, but it reads whole documents, needs about two dozen patches against its own rules, and adds a runtime dependency to `packages/client`.
- **C. Our own block rules with a library for inline markup.** Still a dependency, and colour ranges are tracked by position, which a library's output does not carry cleanly.

The owner chose A.

## Design

The work is in five layers. Each depends only on the ones above it. One small change goes before them all: every existing reader learns the new form of a command link (see Layer 5 and Rollout).

### Layer 1 — Types and the line reader (`packages/shared`, `packages/parser`)

**The line model.** The reader's output is the model the standard's `VECTORS.md` defines: one record for each line the client shows, with its `kind` (`blank`, `paragraph`, `heading`, `item`, `continuation`, `code`, `tableHeader`, `tableRow`, `rule`, `summary`), its content text, its levels (`level`, `quote`, `list`, `section`), list details (`marker`, `number`, `task`), `language`, `open`, `align`, `cells`, and `spans`. The type lives in `packages/shared`.

A span covers a range of content text, counted in UTF-16 units, and carries what Markdown set (`bold`, `italic`, `strike`, `code`, `link` with `destination` and optional `title`) and what arrived with the line from outside Markdown (a `TextStyle`, and an OSC 8 link's address).

**The reader.** `packages/parser` gains a line reader with state:

- `line(text, ranges?)` reads one Markdown line and returns the records it produces: none for a fence line, a delimiter row, or a `<details>` or `</details>` line; one for most lines.
- `prompt()` tells it a prompt arrived, which ends a table.
- `end()` ends the message, which closes everything open.

`ranges` are style ranges over `text`, whose escape sequences have already been removed. The reader carries each range onto the content text it produces, so a colour that started between two markers lands on the right characters. This is how the standard's rule that "a sequence never splits a Markdown marker" is met: the reader never sees the sequence.

**A possible table header is not held back.** The reader returns it at once as a paragraph. If the next line is a delimiter row with as many cells, the reader says so, and the paragraph becomes the table's header. Nothing waits on a timer. (This changes one line of what was played back to the owner; see the calls at the end.)

**The reader knows nothing about MUDdown.** Container fences are removed before it, as today. Link schemes are the renderer's business: the reader reports a link's destination as written.

**The vectors and the standard's text are added to the repository** with this layer: `markdown-test-vectors.json` and `VECTORS.md` from the 1 December draft, and the draft's text, so that a builder and a reviewer work from the same words.

### Layer 2 — The stream (`packages/telnet`)

Project 1's chain is parser, negotiator, decoder, colour codes, line assembler. It already consumes every OSC sequence and reports its number and payload.

**Where a sequence arrived.** The standard's rules turn on whether a sequence came before the first character of a line or in the middle of one. The line assembler reports that with each OSC it passes on.

**A Markdown tracker** follows the line assembler. It:

- reads OSC 67 sequences by the standard's rules for fields, parameters, terminators and length, and ignores what it does not know;
- decides for each line whether it is a Markdown line, and which message it belongs to;
- keeps each message's name (`id`), mark and table hints, and the 64 most recent names;
- reports, in order: a message opening, Markdown lines (text plus style ranges), a message closing, and a change (mark, check, uncheck) resolved to the message it names. A change that names no known message is dropped here.

A prompt is never a Markdown line and passes through as it does today. Lines sent while Markdown is off pass through as they do today.

**A line shown after the quiet wait.** While Markdown is off, project 1's behaviour stands: the shown text is provisional, and the whole line replaces it when the rest arrives. While Markdown is on, the shown text is a prompt and stays one. The text that arrives afterwards is a line of its own, and a Markdown line if Markdown is on when its first character arrives. The reader is told of the prompt, so it ends a table.

**OSC 8 links as data.** Three vectors need to know which characters an OSC 8 link covers, because a Markdown link under one is shown as typed. The chain records an OSC 8 link's address as part of a run's style. Nothing draws or activates it in this project.

**The capability.** The negotiator gains an option, off by default. With it on, the client reports the NEW-ENVIRON user variable `MARKDOWN` as `"1"` wherever it reports user variables, and the tracker is active. With it off, the variable is `"0"`, and the tracker consumes OSC 67 sequences and passes every line through as plain text, as the standard requires of a client with Markdown turned off.

### Layer 3 — Messages (`packages/shared`, `packages/client`)

The telnet session turns what the tracker reports into messages of the shape the web client already shows.

**A Markdown message from a telnet game** is an ordinary envelope of type `narrative`:

```ts
{
  v: 1, id, type: "narrative", timestamp,
  muddown: string,              // the Markdown lines, as the game sent them, colour codes removed
  meta: {
    styles?: StyleRange[][],    // for each line of muddown, ranges that carry colour or an OSC 8 address
    mark?: MessageMark,         // "neutral" | "ok" | "info" | "warn" | "error" | "busy" | six hex digits
    table?: { grid?, stripes?, rowHeaders? },
    continues?: string,         // id of the message this one carries on
  }
}
```

- The lines of one game message that arrive together become one envelope. Lines that arrive later become another envelope whose `continues` names the first. The mark and hints travel on the first.
- A prompt between two parts of a game message is a terminal message of its own, as in project 1, so the scrollback keeps the order things arrived in.
- Lists, code blocks and sections open at the end of one part stay open in the next. A table does not survive a prompt.
- A message that opens and closes with no lines produces no envelope.

**An update** changes a message already shown:

```ts
{
  v: 1, id, type: "update", timestamp,
  muddown: "",
  meta: { update: { target: string, mark?: MessageMark | "none", check?: number[], uncheck?: number[] } }
}
```

`target` is the id of the first envelope of the message. `check` and `uncheck` count the message's tasks from 1, across all its parts. An update never carries text: the standard has no way to replace a message's text, and MUDdown gains none.

**Terminal messages are unchanged.** Project 1 expected `replaces` to be reshaped into a general update. It stays as it is: it is a different operation (a new line takes a prompt's place), it is only ever needed for prompts, and it works.

**`SessionMessage` gains the update type. `ServerMessage` does not change**, so no other client's handling of message types changes. This is what project 1 did for terminal messages.

**The renderer.** `packages/client` gains a drawing layer that turns line records into HTML, and `renderMuddown` is rebuilt on it: remove container fences, read every line, end, draw.

- It escapes every piece of text. A code span, a code block, a cell and a summary are text like any other.
- It is told which link schemes are live. For a MUDdown server's message: the six game schemes, `http` and `https`, and a path on this site, as today. For a telnet game's message: none, in this project. A link that is not live is drawn as its text.
- It draws headings as headings at the level sent, lists as lists, a table as a table with header cells (and row headers with `rowHeaders`), a section as a `<details>` element with its summary, and a task as its text with a box that says its state in words to a screen reader.
- It can draw a message whole, as `renderMuddown` does, and it can draw the lines of a later part **as additions**: earlier lines are not drawn again. How it does that with no DOM is the builder's choice; one way is for the drawing layer to emit a short list of steps (open a container, add a line, close a container) that a string builder and the page both follow.

### Layer 4 — The pages (`apps/website`)

**`/connect`** turns the capability on and handles the three message kinds.

- **Look.** Markdown paragraphs, lists and tables use the site's reading font. Headings get a visible scale. Code spans, code blocks and all text sent with Markdown off stay fixed-width. Colour the game sent wins over any colour the page picks.
- **Gutter.** A narrow gutter runs down the left of the output from the start, so text never shifts when the first mark arrives. A marked message has a dot beside its first line. Marked messages that follow one another are joined by a line; anything between them breaks it.
- **Marks.** Each named value has a colour and a name from the page's own theme, and the name reaches a screen reader. `busy` may animate, and does not when the system asks for reduced motion. A change redraws the dot and nothing else.
- **Sections** start folded or open as the game asked. The summary is a Tab stop, announced as a button with its state. Enter or Space folds and unfolds. Folded lines stay in the page.
- **Tables** grow row by row as rows arrive. `grid` and `stripes` are followed. Lines and shading are derived from the theme's colours and reach about 3:1 contrast against the background.
- **Tasks** show their box and state. The box does nothing when clicked, because it acts through the task's link and links are project 3. When an update ticks or clears a task, the page announces the task and its new state to a screen reader.
- **Additions.** When a continuing part arrives and nothing has been shown since the part before it, the new lines go into the same block of the page, so a table that arrives in two pieces is one table. Otherwise the part starts a new block, with its open lists and sections carried on.
- **Scrollback.** Project 1's limit of 5,000 lines counts Markdown lines too. An update for a message that has scrolled away is ignored.

**The desktop app** calls `renderMuddown` and has its own stylesheet. It gets the same styles for the newly working constructs, checked by hand in a build of the app.

**`/play`** switches to the rebuilt `renderMuddown`. MUDdown's own messages keep their current look. Constructs that newly work (code blocks, nested and numbered lists, headings below level 3, strikethrough, escapes, folding sections, task lists, table headers and alignment) are styled as on `/connect`. Because the drawing code is shared, `/play` could show marks and apply updates, but no MUDdown server sends them and this project does not wire or test that path.

### Layer 5 — Content, specification and documents

**Command links.** A command with a space is written `[open chest](<cmd:open chest>)`. This changes:

- 15 room files, and the server code that builds dialogue choices and the combat Attack link;
- the specification's examples, and the examples in the `room-creation`, `npc-creation` and `muddown-format` skills;
- every reader that finds game links with its own pattern, so that each accepts both forms: the ANSI renderer, the mobile renderer, the Discord renderer, `extractLinks` in `packages/parser`, the server's compliance check, and today's web renderer until it is replaced.

The rebuilt web renderer reads the dialect and accepts only the standard's form. A link's target is the destination as written, with no percent-decoding, as today.

**Content.** Wrapped paragraphs in room files are unwrapped in the files themselves: 24 files, 65 line joins, across the game world and the test fixture world. Text the server builds in code, and the prompts that ask a language model for room descriptions and dialogue, are checked against the standard's "Differences from a Stock Parser". The known risk is a table without a delimiter row, which today's renderer draws as a table and the dialect reads as paragraphs.

**The specification** (`packages/spec/SPECIFICATION.md`):

- §1 and §2: the claim that any CommonMark renderer gives reasonable output is replaced. MUDdown's Markdown is the Markdown Text dialect, version 1, with container blocks and game link schemes added. The section names the standard and summarises what a writer most needs to know: every newline is a line break; what is left out; where it differs from a stock parser.
- §6: the `update` type; `meta.mark`, `meta.table`, `meta.styles` and `meta.continues`. A mark, table hints and updates are optional for a client. A client ignores what it does not support, and a server never relies on a mark alone to say something.
- A new section on terminal text: the `terminal` type, `meta.terminal`, the fenced fallback in `muddown`, prompts and `replaces`, and the rules project 1 kept in its design document (literal text, fixed-width, colour as decoration, the log region).
- §8: headings, lists, tables, sections, marks and tasks.
- §10: where the new requirements sit in the conformance levels.
- The version becomes 0.2.0-draft, because the paragraph rule changes how an existing document reads.

**Other documents:** the `telnet-client`, `muddown-format`, `room-creation` and `testing` skills; `AGENTS.md` (package table and dependency graph, where `client` gains `parser`); `PROJECT_PLAN.md`; and, after the stack merges, the wiki pages the `wiki-sync` check names.

## Security

- Every rule in project 1's design and the `telnet-client` skill stands.
- `<details>`, `</details>` and `<summary>` are matched as whole lines by the reader and drawn by the renderer as its own elements. No other text from a game reaches the page as markup.
- A link's destination from a telnet game is never placed in an `href` in this project.
- A title is plain text.
- Nothing is fetched. An image is its alt text.
- A change sequence only redraws a dot or a box. It sends nothing to the game.
- The limits in Constraints are enforced in the reader and the tracker, and each has a test.

## Testing

- **The vectors.** All 237 pass, run from the bytes a server sends to line records and message state, through the same code the page uses and with no DOM. The plan may run the vectors that need no escape handling against the reader alone, earlier.
- **Reader** (`packages/parser`): each line rule; each limit; ranges carried through every kind of marker; the table header becoming a header after the fact.
- **Stream** (`packages/telnet`): each form of the sequence, both terminators, unknown fields and parameters, the length limit, a sequence at every position in a line, every split point of a sample stream, the capability on and off, and changes for known, unknown and forgotten names.
- **Renderer** (`packages/client`): each line kind to HTML; every text position with `<script>`, an `<img onerror>` and a quote character; the link policy for both kinds of message; additions leaving earlier output untouched.
- **End to end** (`packages/e2e`): the stub game sends Markdown messages. The protocol suite checks the capability in the NEW-ENVIRON answer and the messages and updates a session emits.
- **Browser, `/connect`:** a heading, a nested list, a table with hints, a code block that keeps its spacing, a section folded and unfolded by keyboard, a mark that changes, a task that is ticked, a table that arrives in two pieces, a prompt in the middle of a list, a hostile message (a `cmd:` link, a `javascript:` link, raw HTML, an unclosed fence), and roles and names for assistive technology.
- **Command links:** each existing reader finds a link in both forms and gives the same target for each. On `/play`, a dialogue choice and the Attack link still send their commands after the switch.
- **A line shown after the quiet wait:** with Markdown off it is replaced as before; with Markdown on it stays a prompt, the rest is a line of its own, and an open table ends.
- **Browser, `/play`:** the existing suite passes on unwrapped rooms, and a room that uses a code block and a nested list draws both.
- **World integrity** passes after the content change.

## Rollout

- A stack of pull requests, one per layer, in the order above.
- **Readers first.** The change that lets every existing reader accept both forms of a command link goes at the bottom of the stack and can merge and ship on its own.
- The rebuilt renderer lands beside today's. `renderMuddown` switches to it in the same pull request as the content and server-string changes, because either without the other draws rooms and links wrongly.
- **Installed desktop builds.** A build from before the readers-first change shows a command link in the new form as raw text. The pull request that switches the server waits until a desktop release that accepts both forms is out. How long to wait after that release is the owner's call when the stack is ready.
- `/connect` reports `MARKDOWN` only in the layer where the page can draw everything. Before that, the option stays off.
- Nothing here depends on the going-live steps left from project 1.

## Owner decisions (2026-12-07)

- MUDdown's markup becomes the dialect exactly, plus container blocks and game links. Wrapped paragraphs are unwrapped.
- Marks, table hints and the update message are part of MUDdown's wire protocol and specification now. MUDdown's own server sends none of them yet.
- On `/connect`, Markdown uses the reading font with sized headings and marks in a gutter. Plain game text and code stay fixed-width.
- Everything in version 1 of the standard ships on the web. Not in this project: a switch to turn Markdown off, clickable links from telnet games, images, colouring code, the other three renderers, and MUDdown's server sending marks.
- The parser is written by hand, reading a line at a time.
- A command with a space is written in the standard's form, `[open chest](<cmd:open chest>)`, and every reader accepts both forms before the server switches.
- While Markdown is on, a line shown after the quiet wait stays a prompt, and the rest is a line of its own.

## Calls made in this design, for the owner to check

1. **A possible table header shows at once** as a paragraph and becomes the header when its delimiter row arrives. The owner was told it would wait for the next line. Showing it at once needs no timer and cannot leave a line unseen when a game goes quiet.
2. **A telnet game's Markdown message travels as type `narrative`**, with its source in `muddown` and its colour in `meta.styles`. No new message type for it.
3. **Lines that arrive later are a new envelope with `meta.continues`**, not an update. An update carries no text.
4. **`replaces` on terminal messages stays as project 1 built it.** Project 1 expected this project to reshape it.
5. **`ServerMessage` does not change.** The update type joins `SessionMessage` only, until a MUDdown server sends one.
6. **Marks, table hints and updates are optional for a client in the specification.** `/connect` supports them. `/play` shares the drawing code but does not wire or test them in this project.
7. **OSC 8 link addresses are recorded as data** in this project, because three vectors need them. Nothing draws or activates them.
8. **The specification's version becomes 0.2.0-draft.**
9. **The standard's draft text and its vectors are committed to the repository**, pinned to the 1 December draft.
10. **Headings from a game are real headings at the level the game sent**, inside the output log, as the standard's accessibility section asks.
11. **The capability is an option on the negotiator, off by default**, and reports `"0"` when off. Project 1 left the variable out entirely.
12. **No features-page entry, navigation change or wiki player pages** in this project. They wait for the first listed game.
13. **The desktop app's stylesheet gets the new styles** in this project, checked by hand.
14. **The server's switch to the new link form waits for a desktop release** that accepts both forms.

## What is left to the builder

- The exact TypeScript names and signatures, and how the reader reports that a paragraph has become a table header.
- How the drawing layer supports additions without a DOM.
- How a list or section that is open across a prompt is drawn in two blocks. The minimum: no text dropped, and nesting depth kept.
- Class names, the heading scale, the mark colours and the gutter's width, within the look the owner chose. A reasonable reference for headings is 2, 1.5, 1.25, 1, 0.875 and 0.85 times body size.
- Where in the repository the vectors and the standard's text live, and how two packages' tests read one copy.
