# Telnet Games in the Web Client — Design

**Project 1 of 6: connect and play in coloured text**

Date: 2026-12-06. Status: approved by the owner on 2026-12-06.

## Intent

MUDdown's clients should be able to log on to StickMUD, and in time to other telnet games, so that those games can draw closer to MUDdown one step at a time. The steps form a ladder:

1. plain coloured text,
2. clickable links (OSC 8),
3. text the game marks as Markdown (OSC 67),
4. messages the game labels by kind (room, combat),
5. native MUDdown.

A game on any rung should be playable, and each rung it climbs should look better in a MUDdown client with no new client work for that game. The owner wrote or co-wrote the six MUD standards that make up most of this ladder (OSC 8 Hyperlinks, Markdown Text, GMCP Authentication, MCMP, MCVP, Speech to Text), and StickMUD already implements all six as a server.

This document designs the first rung for the web client: a player opens a page on muddown.com, picks StickMUD or types a game's address, and plays in coloured fixed-width text. It also records the order of the projects that follow, so the first one is built with the rest in mind.

## Where this sits

| # | Project | Standards it brings in |
|---|---------|------------------------|
| 1 | **Connect and play in coloured text** (this document) | Telnet core, TTYPE/MTTS, NAWS, NEW-ENVIRON/MNES, CHARSET, colour codes |
| 2 | Markdown Text | OSC 67 on/off/change, the `MARKDOWN` capability, MUDdown's Markdown brought in line with the standard's dialect and test vectors, updating a block already on screen, and the spec's section on terminal text |
| 3 | Links | OSC 8 with its capability variables: `send:`, `prompt:`, web links, tooltips, menus, styles and the rest |
| 4 | Sign-in and game data | GMCP, `Char.Login` 2 (password hand-off, browser sign-in, reconnect tokens), `gmcp:` links |
| 5 | Vocabulary and media | MCVP (`Client.Vocabulary` 1), MCMP (`Client.Media` 2) |
| 6 | Desktop, mobile and terminal apps | The same layers in the other clients |

Each gets its own design and plan when its turn comes.

Ruled out for the whole track: triggers, aliases, scripting, a mapper, MXP, MSP, MSDP. Speech to Text has no wire protocol of its own and stays with Phase 7 of `PROJECT_PLAN.md`; it becomes worth revisiting once MCVP is in.

Deferred, as a separate track: the telnet bridge (`packages/bridge`) adopting these standards as a *server*, so MUDdown's own game offers them to Mudlet players. It is best done after project 2, which produces the Markdown dialect code the bridge would need.

Two things outside this repository must exist before a player can reach StickMUD from the web. Neither blocks development here.

- `mudrelay`, the WebSocket relay a game runs for itself: [StickMUD/mudrelay#1](https://github.com/StickMUD/mudrelay/issues/1).
- StickMUD's side of the relay: StickMUD/StickMUD#3153 (private repository).

## Goals

- A new, DOM-free package that speaks telnet as a client and turns a byte stream into styled lines and prompts.
- A session class in the client library that connects over WebSocket and emits messages the web page can show.
- A new page, `/connect`, with a list of games and a box for any `wss://` address.
- A full StickMUD text login and play session works: banner, menu, name, hidden password, colours, prompts, pager.
- Output from a game is never trusted. Nothing a game sends can become HTML, a link, or a MUDdown block.
- MUDdown's servers are not in the path of a session and learn nothing about it.

## Non-goals

- Markdown, links, GMCP, sign-in, media and vocabulary (projects 2 to 5). In this project OSC 8 links show as their plain text and GMCP is refused.
- Compression (MCCP).
- Remembering addresses, settings or anything else between visits. The page stores nothing.
- Reconnecting automatically. A telnet session cannot be resumed without signing in again.
- A screen-reader flag sent to the game (MTTS bit 64). Worth adding later as an explicit choice by the player.
- Any change to `/play`, to the game server, or to the bridge.
- The other apps.

## Anti-goals

These would make the project a failure even if it worked.

- MUDdown's server relaying or seeing a player's session with another game. That is the third-party relay problem `mudrelay` exists to remove.
- A game being able to put markup, script, or a working link on the page.
- A game being able to imitate the client's own notices ("connection lost", "enter your password") convincingly.
- A password showing in the scrollback, the command history, or storage.
- Code copied from Mudlet or mudlet-web. Both are GPL; MUDdown is MIT.

## Constraints

- Browsers can only open WebSockets, and only `wss://` from an `https://` page.
- TypeScript conventions from `AGENTS.md`: strict, `type` imports, `.js` import extensions, discriminated unions over optional fields, no `as` where a guard works.
- No new runtime dependencies.
- The privacy policy, its compliance test and the `privacy` skill must stay in step with what the site does.
- Accessibility rules from spec §8 apply to the new page.
- Node 22.23.4 or later (it has a global `WebSocket`, which the tests use).

## What research found

**In MUDdown**

- `renderMuddown()` (`packages/client/src/renderer.ts`) turns one message's markup into an HTML string. `play.astro` appends one block per message into `#game-output` (`role="log" aria-live="polite"`). Nothing can change a block after it is shown, and there is no scrollback limit.
- The spec has no way to express colour, and its principles say structure over decoration.
- `packages/bridge/src/telnet.ts` is a telnet codec for the *server* role, built on Node `Buffer`. It is not reusable in a browser as it stands.
- Production nginx sends `connect-src 'self' wss://muddown.com wss://www.muddown.com` (`deploy/nginx/security-headers.conf:20`), which blocks a WebSocket to any other host.
- The privacy compliance test (`packages/server/tests/privacy-compliance.test.ts`) checks local storage use in `play.astro` only.
- The harness has no stub server for anything but the MUDdown game server. `ws` is already a dependency of `packages/harness` and `packages/e2e`.
- `packages/parser` is the smallest package with tests and is the template for a new one. A new folder under `packages/` needs no `turbo.json` change.

**On the wire from StickMUD** (an LDMud game)

- On connect it sends, in one burst: `WILL CHARSET`, `DO TTYPE`, `DO NEW-ENVIRON`, `DO NAWS`, `WILL GMCP`, `WILL MXP`, `WILL MSP`, `WILL MSSP`. Once all eight are answered the login screen starts at once; otherwise it waits three seconds. Refusing GMCP gives the text login.
- Charset is Latin-1 until the client answers a CHARSET request with `ACCEPTED UTF-8`. The request offers `UTF-8 ISO-8859-1 US-ASCII`. Input is decoded with the same charset.
- TTYPE is asked up to four times: client name, terminal type, `MTTS <n>`, and a repeat of the last to end the list. The MTTS bits it acts on are ANSI, 256 colours, truecolour, UTF-8 and screen reader.
- NEW-ENVIRON: it sends an empty `SEND` (all variables). Of the standard variables it reads only `CLIENT_VERSION`, for display.
- Passwords: the driver sends `WILL ECHO` before a hidden prompt and `WONT ECHO` after the line.
- Prompts end with `IAC GA` only for Mudlet or when a player setting is on. A new client gets **no prompt marker at all**, during login or in the game. `IAC EOR` is never sent.
- Line endings are mixed: `CR LF` on plain lines, bare `LF` on lines that contain colour codes.
- Colour is on by default: 16 colours, `38;5;n`, `38;2;r;g;b`, bold, dim, italic, underline (including the colon forms `4:2` to `4:4`), blink, reverse, strike, overline. No cursor movement, screen clearing or window titles. `BEL` comes only from the `ping` command.
- Every prompt, including the pager's, takes a whole line. Nothing reads single keys.

## Approaches considered

**A. One renderer (chosen).** An adapter turns the game's stream into messages of the same shape the web client already shows. Text the game marks as Markdown will go through the MUDdown renderer (project 2); unmarked text is shown as fixed-width coloured lines. When a game later labels a message as a room or combat, it maps onto MUDdown's block types. Costs: MUDdown's Markdown must match the Markdown Text standard, and a block on screen must become updatable. Both fall in project 2.

**B. A separate terminal view.** Telnet games get their own scrollback renderer and the MUDdown renderer stays for native servers. Quicker to a first session, but two renderers to keep, and a game that adds richer markup gains nothing from MUDdown's side.

**C. Translate on the MUDdown server.** Clients stay unchanged and the server logs in to the game for the player. Rejected: it makes MUDdown the relay that sees passwords and hides the player's address.

**D. Embed mudlet-web.** Rejected: GPL code, and a second client inside the first.

The owner chose A on 2026-12-06.

## Design

### Layer 1 — `packages/telnet` (new package `@muddown/telnet`)

Pure TypeScript. No DOM, no Node built-ins, no runtime dependencies, no timers of its own. Bytes are `Uint8Array`. Its output types live in `packages/shared` and are imported as types only, the way `packages/parser` does it. Modelled on `packages/parser` for its `package.json`, `tsconfig.json` and tests. It has four stages, each testable alone.

**1. Telnet parser.** A state machine over incoming chunks. It yields text bytes, commands (`GA`, `EOR`, `NOP`), option requests (`WILL`/`WONT`/`DO`/`DONT` plus the option), and subnegotiations. It must give the same result however the stream is split into chunks, including in the middle of an `IAC` sequence. `IAC IAC` is one 0xFF data byte. A subnegotiation longer than 64 KiB is dropped.

**2. Negotiator.** Ignores a request identical to the last one received for that option and direction, so two peers never loop. The answers come from a table, so later projects switch options on by changing data:

| Option | Answer | Behaviour |
|--------|--------|-----------|
| TTYPE (24) | `WILL` | Answers each `SEND` in turn: `MUDdown`, `XTERM-TRUECOLOR`, `MTTS <n>`, then `MTTS <n>` again. `n` is ANSI (1) + UTF-8 (4) + 256 colours (8) + truecolour (256) + MNES (512), plus SSL (2048) when the connection is `wss://`. That is 781, or 2829 with SSL. |
| NAWS (31) | `WILL` | Sends columns and rows, and again whenever the page reports a new size. Minimum 20 by 10. |
| NEW-ENVIRON (39) | `WILL` | Answers `SEND` (empty or named) with `CLIENT_NAME`, `CLIENT_VERSION`, `CHARSET`, `MTTS` and `TERMINAL_TYPE`, in the form the MNES text requires. No `OSC_HYPERLINKS*` or `MARKDOWN` variables: those are promises this project cannot keep. |
| CHARSET (42) | `DO` | On a request, accepts `UTF-8` if offered, else `ISO-8859-1`, else `US-ASCII`, else rejects. Never asks first. |
| ECHO (1) | `DO` | Reports "input is hidden" on `WILL ECHO` and "input is visible" on `WONT ECHO`. Never offers to echo. |
| EOR (25) | `DO` | `IAC EOR` marks the end of a prompt, as `IAC GA` does. |
| SGA (3) | `DONT` | Refused so that a game which sends `GA` keeps sending it. |
| Anything else | `DONT` / `WONT` | Includes GMCP (201), MSSP (70), MSP (90), MXP (91), MSDP (69), MCCP (85 to 87), LINEMODE (34). |

**3. Text decoder.** Incoming bytes are decoded as UTF-8, and any byte that is not valid UTF-8 is read as Latin-1. That one rule shows both kinds of game correctly before and after CHARSET is settled, and a multi-byte character split across chunks must still decode. Outgoing text is encoded in the negotiated charset; with none negotiated, in the game's listed encoding, defaulting to UTF-8. A 0xFF byte in outgoing data is doubled. A line the player sends ends with `CR LF`.

**4. Text and line stage.** Works on decoded text.

- *Colour and style (SGR).* Reset; bold, faint, italic, underline, blink, reverse, strike, overline and their off codes; the 16 colours and their bright forms for foreground and background; `38;5;n` and `48;5;n`; `38;2;r;g;b` and `48;2;r;g;b`; the colon-separated forms of all of these; default colour codes. Underline style variants (`4:2` and so on) are plain underline. Blink is accepted and shown as steady text. Conceal is ignored, so text is never hidden. Unknown codes are ignored. Style carries across lines until reset, as in a terminal.
- *Other escape sequences.* Every other CSI sequence is consumed and dropped. An OSC sequence (ending in `BEL` or `ESC \`) is consumed and reported with its number and payload, so projects 2 and 3 can attach to OSC 67 and OSC 8; in this project nothing acts on them, and the text an OSC 8 link wraps shows as ordinary text. Limits: 64 KiB for an OSC payload, 256 bytes for a CSI sequence. A sequence over its limit is abandoned and dropped.
- *Control characters.* `LF` ends a line. `CR` is dropped, which makes `CR LF`, `LF CR`, bare `LF` and `CR NUL` all one line end. `TAB` advances to the next multiple of eight columns. `BEL` is reported and otherwise ignored. All other control characters are dropped.
- *Lines and prompts.* A complete line is emitted when it ends. Text with no line end is a prompt: it is emitted at once on `GA` or `EOR`, and otherwise when the session tells the stage that the connection has been quiet (see Layer 3). A prompt emitted on quiet is provisional: if more text arrives on the same line, the stage emits it again as a replacement for the earlier one. Text still waiting when the player sends a line is emitted as a prompt first, so nothing the game sent is lost. A line longer than 8,192 characters is broken.

The output of the package is a stream of lines and prompts, each a list of runs:

```ts
type Color =
  | { kind: "palette"; index: number }   // 0–255
  | { kind: "rgb"; r: number; g: number; b: number };

interface TextStyle {
  fg?: Color; bg?: Color;
  bold?: true; faint?: true; italic?: true; underline?: true;
  strike?: true; overline?: true; inverse?: true;
}

interface TextRun { text: string; style?: TextStyle }
```

plus the bytes it wants sent, and the "input is hidden / visible" and bell reports.

### Layer 2 — Terminal messages (`packages/shared`)

Unmarked game text is carried as plain text with its colours beside it as data. It is never written into MUDdown markup, for two reasons: the spec's principles put structure above decoration, and text that is never parsed as markup cannot close a block early or turn into a `cmd:` link.

A new message type in `packages/shared`, alongside `Color`, `TextStyle` and `TextRun`:

```ts
interface TerminalMessage {
  v: 1;
  id: string;
  type: "terminal";
  timestamp: string;
  muddown: string;            // the same text as a fenced code block
  meta: {
    terminal: {
      lines: TextRun[][];
      prompt?: true;          // a single line that has no line end yet
      replaces?: string;      // id of the prompt message this one supersedes
    };
  };
}
```

- `muddown` holds the lines as a Markdown fenced code block whose fence is longer than any run of backticks in the text, so that the field always holds valid, literal Markdown.
- `ServerMessage` is not widened, so no other client's `switch` on message type changes. A new union covers "a message from either kind of session".
- A prompt always travels as a message of its own, holding exactly one line, so that `replaces` can name it without touching the complete lines around it. `replaces` exists for prompts that turn out to be the start of a longer line, and for a prompt whose line is later completed. It is the only kind of update in this project; general block updates are project 2.

**A terminal message is rendered from `meta.terminal` and is never passed to `renderMuddown`.** That function has no fenced-code handling today: given the `muddown` field it would turn game text such as `[x](cmd:drop all)` into a working link. Fence support in the renderers belongs to project 2.

**The spec does not change in this project.** No server sends this type, the renderers do not yet honour the fenced fallback, and project 2 will reshape `replaces` into a general update. The spec's section on terminal text is written in project 2, when all three are settled. Until then the rules for a client live in this document and in the `telnet-client` skill: treat the text as literal, render it fixed-width with its spacing, treat colour as decoration only (§8), and put it in the log region.

### Layer 3 — Session and rendering (`packages/client`)

**`TelnetSession`.** The counterpart of `MUDdownConnection` for a telnet game.

- Opens a WebSocket with binary frames, offering the subprotocols `telnet.mudstandards.org`, `telnet` and `binary` (the three `mudrelay` accepts; all mean a telnet stream in binary frames). Chrome fails a handshake when subprotocols were offered and the server chose none, so if the connection fails before it opens, the session tries once more offering no subprotocol. That keeps simple WebSocket-to-telnet endpoints usable from the address box. A text frame from the server is read as UTF-8 bytes of the same stream.
- Feeds Layer 1 and sends what it asks to send.
- Owns the quiet timer: 250 ms after the last bytes, it tells the line stage the connection is quiet.
- Groups the complete lines from one incoming frame into one `TerminalMessage`, at most 200 lines each. A prompt is sent as its own message.
- Events: opened, message, input hidden or visible, closed (with the close code and reason, and whether the connection ever opened). A failed connection is reported as a close with `opened: false`; browsers always follow an error with a close, so there is no separate error event. Methods: send a line, report a new size, dispose.
- No automatic reconnect.

**Address check.** One function decides whether an address may be connected to. It accepts `wss://host[:port][/path]`. It accepts `ws://` only for `localhost`, `127.0.0.1` and `[::1]`, for development and tests. It rejects anything with a username or password in it, and anything that is not a WebSocket URL. It returns the address to connect to and the host name to show the player.

**Rendering.** A pure function turns `TextRun[][]` into an HTML string: one element per line, one `span` per run, every piece of text through `escapeHtml`. The 16 base colours are CSS classes, so the theme controls their contrast; other colours are inline styles built only from validated numbers. Nothing from the game reaches an attribute or tag as text.

**Mobile bundler.** `apps/mobile/metro.config.js` lists workspace packages by name. Because `@muddown/client` now depends on `@muddown/telnet`, the new package needs an entry there.

### Layer 4 — The page (`apps/website/src/pages/connect.astro`)

A new page, separate from `/play`, which is built around MUDdown accounts and characters.

**Choosing a game**

```
┌───────────────────────────────────────────────────────────┐
│ Connect to a game                                         │
│                                                           │
│ Games                                                     │
│ ┌───────────────────────────────────────────────────────┐ │
│ │ StickMUD            (the entry's description)    [Connect] │
│ └───────────────────────────────────────────────────────┘ │
│                                                           │
│ Another game                                              │
│ Game address  [ wss://example.com/ws              ] [Connect] │
│ MUDdown doesn't run this game. What you type, including   │
│ passwords, goes to the address above.                     │
└───────────────────────────────────────────────────────────┘
```

- The list comes from a data file in the website (`id`, `name`, `url`, `description`, `website`, optional `encoding`). It starts empty. With no entries, the "Games" part is not shown.
- `#game=<id>` selects a listed game. It is a fragment, not a query string, so the choice is never sent to MUDdown's server or written to its logs. It never connects by itself; the player still presses Connect. A typed address is never read from the URL, so a link cannot send someone to an arbitrary server.
- Address errors show next to the box.

**Playing**

```
┌───────────────────────────────────────────────────────────┐
│ StickMUD · www.stickmud.com · Connected      [Disconnect] │
├───────────────────────────────────────────────────────────┤
│ Welcome to StickMUD!                                      │
│                                                           │
│   [1] Log in to an existing character                     │
│   [2] Create a new character                              │
│                                                           │
│ Choice [1]: 1                                             │
│ Character name: yourname                        │
│ Password:                                                 │
├───────────────────────────────────────────────────────────┤
│ > [••••••••                                             ] │
└───────────────────────────────────────────────────────────┘
```

- **Status bar**, outside the scrollback: the game's name, the host, the connection state, and Disconnect or Reconnect. The host is always visible.
- **Output**: `role="log"` with `aria-live="polite"`, fixed-width, spacing kept, long lines wrapped. At most 5,000 lines are kept; the oldest are removed. It follows new output only while the player is at the bottom.
- **Client notices** (connecting, connected, closed and why, errors) appear in the status bar and as rows in the output that a game cannot imitate with colour codes: not fixed-width, and with a full-row background.
- **Input**: Enter sends the line, including an empty one (the pager needs it). Up and down recall earlier lines through the existing `CommandHistory`. What the player sends is echoed after the prompt.
- **Hidden input**: while the game says input is hidden, the box masks what is typed, and the line is not echoed and not added to history.
- **Size**: columns and rows are worked out from the output area and the width of a character, and reported again (debounced) when the window changes.
- **Links**: none. No text from a game is clickable in this project.
- **Storage and network**: no local storage, no cookies, and no requests to MUDdown's API from this page's script. The page uses the site's `Base.astro` layout unchanged, so loading it is an ordinary site request, including the layout's existing sign-in check for the navigation bar.

The page is reachable by URL as soon as it ships. The navigation link and the features-page entry are added in the same change that adds the first game to the list.

### Deployment

The site-wide `connect-src` stays as it is. The `/connect` page alone is served with a copy of the security headers whose `connect-src` is `'self' wss:`. nginx replaces, not merges, `add_header` in a `location`, so the copy repeats every header, the way the static-asset location already does. This touches `deploy/nginx/` (a second snippet and the `location`), `deploy/setup.sh` and `deploy/patch-nginx.sh`. A test keeps the two snippets identical apart from `connect-src`.

The desktop app's policy already allows any `wss:` host.

### Privacy

- `privacy.astro` gains a short passage: the Connect page opens a connection straight from the player's browser to the game they choose; MUDdown's servers are not part of it and receive nothing about it; the game's operator sees the player's IP address and everything they type, and that operator's own policy applies. Loading the page is an ordinary visit to the site; which game is chosen is not sent to MUDdown. The revision date changes.
- The compliance test is extended to `connect.astro`: no `localStorage.setItem`, and no `fetch` or `XMLHttpRequest` in the page's script.
- The `privacy` skill's tables are updated to match.

### Tests

- **`packages/telnet`**: the parser against every possible split point of a sample stream; each row of the negotiation table, and that a repeated request gets no second answer; the TTYPE sequence; NAWS encoding, including a size byte of 0xFF; the NEW-ENVIRON answer; CHARSET accept, fall back and reject; hidden-input reports; decoding of UTF-8, Latin-1, and a character split across chunks; every SGR code listed above in both separator forms; OSC and CSI being dropped, and their limits; each control character rule; each line ending; prompts by `GA`, by `EOR` and by quiet, including the replacement; the line length limit; outgoing encoding and 0xFF doubling.
- **A stub game** in `packages/harness`: a WebSocket server that speaks telnet bytes in binary frames from a script (send these bytes, expect those). It can be told to echo no subprotocol, to test the retry. It includes a script shaped like StickMUD's login, written by hand from the facts above. No captured game text is committed: StickMUD is a private repository.
- **Protocol suite** (`packages/e2e/protocol`): `TelnetSession` in Node against the stub: the negotiation exchange, a login with a hidden password, coloured lines arriving as terminal messages, a prompt, a close.
- **Browser suite** (`packages/e2e/browser`): open `/connect`, type the stub's address, see the coloured banner, log in with the password masked and absent from the page text, see the prompt, see the disconnect notice. One case sends `<script>`, an `<img onerror>`, and Markdown link and block syntax, and checks they appear as literal text. The suite's existing rule that any console error fails the test applies.
- **A stand-in relay** for trying a real local telnet game by hand (for example StickMUD's private test server): a harness CLI command that relays WebSocket to one fixed TCP address, bound to loopback. It is a development tool and is never deployed. `mudrelay` replaces it when it exists.
- **A check against the real game.** The stub is written from this document, so tests alone only prove the client agrees with the document. Before the page's pull request merges, the builder runs a full session against StickMUD's private test server (run from a local StickMUD checkout) through the stand-in relay: connect, log in by the text prompts with a hidden password, see colour and prompts, page through a long help file. Anything the real game does differently is fixed in the client and written back into the stub's script as bytes and timing, never as captured game text.

### Documentation

- `AGENTS.md`: the new package in the architecture table and dependency graph.
- A `telnet-client` skill: how to add an option to the negotiation table or an escape sequence to the text stage, and the rules about untrusted output.
- `PROJECT_PLAN.md`: this track added, with a note that Phases 7 and 8 predate the owner's standards work.
- After it ships, the `wiki-sync` subagent decides the wiki pages.

## How it ships

As a stack of pull requests, bottom up, each passing `npm run test:all`:

1. `@muddown/telnet`: parser and negotiator.
2. `@muddown/telnet`: decoder, text and line stage, with the run and colour types in `packages/shared`.
3. Terminal message type, `TelnetSession`, the address check, the renderer.
4. The stub game, the stand-in relay, the protocol suite.
5. The `/connect` page, the browser suite, privacy changes, the nginx change. The check against the real game gates this one.
6. Documentation and the skill.

`deploy/patch-nginx.sh` syncs snippets but does not merge a new `location` into the live, certbot-edited site config, so that part is a manual step on the server. Between the page's merge and that step, `/connect` is reachable by URL in production but cannot connect to another host. It is not linked from anywhere during that time.

Going live is separate from merging, and needs: `mudrelay` released; StickMUD's side live in production; the nginx change applied on the server; then one small change adding StickMUD to the list, the navigation link and the features entry.

## Owner decisions (2026-12-06)

- MUDdown clients as clients of StickMUD and other telnet games, with StickMUD as the reference game.
- Web first.
- Approach A, one renderer.
- The page offers a list of games plus a box for any `wss://` address.
- The relay is a separate project, `mudrelay`, not part of `mudauth` or MUDdown.

## Calls made in this design, for the owner to check

1. Unmarked text travels as plain text plus colour data, not as new colour syntax in MUDdown markup.
2. The spec does not change in this project. The terminal message is a type in `packages/shared`, and its spec section is written in project 2.
3. The page is `/connect`, separate from `/play` and from the Games directory.
4. The relaxed `connect-src` applies to `/connect` only.
5. Nothing is stored: no remembered addresses, no saved settings.
6. `#game=<id>` links never connect without a click, the choice is never sent to MUDdown, and typed addresses never come from the URL.
7. Sign-in in this project is the game's own typed prompts. GMCP is refused until project 4.
8. `SGA` is refused, so games that send `GA` keep sending it.
9. Bytes are read as UTF-8 with a Latin-1 fallback for invalid bytes.
10. No screen-reader flag is sent to games yet.
11. The navigation link waits for the first listed game.
12. `PROJECT_PLAN.md` gets this track added.
13. A failed handshake is retried once with no subprotocol offered.
14. The page keeps the site layout, including its existing sign-in check on load.
15. A session against StickMUD's private test server gates the page's pull request.

## Risks

- **Prompts without markers.** StickMUD sends no `GA` to a new client, so its prompts appear after the 250 ms quiet period, and a pause in the middle of a burst can show a half line as a prompt for a moment before it is replaced. The fix belongs in the game (send `GA` to any client that keeps it on); worth an issue against StickMUD.
- **Browser password managers.** Every game shares the muddown.com origin, so a saved password cannot be tied to one game, and a browser could offer a password saved during one game's session in another's. The masked input must not invite saving or autofill. How well each browser respects that needs checking by hand.
- **Charset switch.** There is no marker for the moment a game switches from Latin-1 to UTF-8. The decoder rule makes this harmless for reading; a non-ASCII character typed in that instant could be sent in the wrong encoding.
- **Imitation.** A game can still print text that reads like a client notice. The distinct notice rows and the always-visible host reduce this; they do not remove it.
- **The relaxed policy.** `/connect` may open a WebSocket to any host. The page holds no MUDdown credentials in script and stores nothing, which limits what that exposes.
- **Fast output.** A game can send text quickly. The scrollback limit and one block per frame bound the cost; real numbers need measuring.
- **The stub is not the game.** Covered by the check against the real game, but only for StickMUD. Other games will surprise the client; the address box is where that shows first.

## Left to the builder

- Names, signatures and file layout inside the packages.
- The exact form of the MNES variables in the NEW-ENVIRON answer, checked against the MNES text.
- Styling of the page, the 16-colour palette, and the look of client notices within the rule above.
- How the input is masked, within the rule about saving and autofill.
- Whether the quiet period needs tuning from 250 ms.
- Where the stub game's scripts live, and the stand-in relay's command name.
- How the nginx snippets are kept in step by a test.
