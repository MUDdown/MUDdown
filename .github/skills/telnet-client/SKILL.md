---
name: telnet-client
description: Use when working on the web client's telnet support (packages/telnet, TelnetSession and terminal text in packages/client, the /connect page), adding a telnet option, escape sequence or colour code, handling an OSC sequence, rendering game output, or testing against the stub game or relay.
---

# Telnet Client Skill

The web client plays telnet games over a WebSocket relay (first target: StickMUD, via [StickMUD/mudrelay#1](https://github.com/StickMUD/mudrelay/issues/1)). Design: [docs/superpowers/specs/2026-12-06-telnet-web-client-design.md](../../../docs/superpowers/specs/2026-12-06-telnet-web-client-design.md). Plan: [docs/superpowers/plans/2026-12-06-telnet-web-client.md](../../../docs/superpowers/plans/2026-12-06-telnet-web-client.md). This is project 1 of 6 (see Phase 12 of `PROJECT_PLAN.md`). Project 2 added Markdown Text: OSC 67 messages, drawn by the client; the standard's copy is in `packages/spec/standards/markdown-text/`. Project 3 added links: OSC 8 hyperlinks (and Markdown links) a game sends, made usable on `/connect`. Its design is [docs/superpowers/specs/2026-12-12-telnet-links-design.md](../../../docs/superpowers/specs/2026-12-12-telnet-links-design.md); the standard's copy is in `packages/spec/standards/osc8-hyperlinks/`.

## The four stages

`packages/telnet` is pure TypeScript: no DOM, no Node built-ins, no timers, no runtime imports. Bytes are `Uint8Array`. Its only outside import is `import type` from `@muddown/shared`. `TelnetClient` (`client.ts`) chains the stages and emits `send`, `line`, `prompt`, `prompt-end`, `echo`, `bell`, `osc` and `link` events, and the `markdown-open`, `markdown-line`, `markdown-close` and `markdown-change` events of the Markdown tracker.

| Stage | File | Job |
|-------|------|-----|
| Telnet parser | `parser.ts` (`TelnetParser`) | Bytes to text, commands, option requests, subnegotiations; same result however the stream is chunked |
| Negotiator | `negotiator.ts` (`Negotiator`) | Per-option on/off state; a repeat of the last request for an option is ignored (the client never asks first), answers from a table; TTYPE/MTTS, NAWS, NEW-ENVIRON, CHARSET; ECHO and EOR (accepted when the game offers them) |
| Decoder | `decoder.ts` (`TolerantDecoder`, `encodeLine`) | Text bytes to strings in the negotiated encoding; tolerant of bad bytes |
| Colour codes and lines | `ansi.ts` (`AnsiParser`), `lines.ts` (`LineAssembler`) | SGR to styled `TextRun`s; runs to lines and prompts |
| Markdown messages | `markdown.ts` (`parseMarkdownSequence`, `MarkdownTracker`) | OSC 67 data to a mode and parameters; which message is open, its remembered name, and which later text belongs to it |

`packages/client` adds `telnet-session.ts` (`TelnetSession`: WebSocket, subprotocols from `TELNET_SUBPROTOCOLS`, quiet-period batching), `telnet-messages.ts` (`TelnetMessageBuilder`: text and OSC 67 to messages), `markdown-html.ts` (`MarkdownDrawer`, `stepsToHtml`, `renderMarkdownMessage`, `validMark`), `markdown-transcript.ts` (`MarkdownTranscript`: scrollback, updates to a block on screen), `terminal-message.ts` (`buildTerminalMessage`), `text-runs.ts` (`renderTextRuns`, `paletteHex`) and `game-address.ts` (`parseGameAddress`). `apps/website/src/pages/connect.astro` is the page.

## Enable or refuse a telnet option

The table is `OPTIONS` in `negotiator.ts`: `local: true` answers `DO` with `WILL`, `remote: true` answers `WILL` with `DO`. An option not in the table is refused. Add or remove an entry, then extend `packages/telnet/tests/negotiator.test.ts` (subnegotiation bodies go in `negotiator-subs.test.ts`). An option with a subnegotiation also needs a handler in `Negotiator`. Never promise a capability the client cannot keep: `/connect` reports every `OSC_HYPERLINKS*` variable except `OSC_HYPERLINKS_GMCP` (`CONNECT_LINK_FEATURES` in `apps/website/src/lib/connect.ts`), because `gmcp:` links wait for project 4. The exact values (client name, terminal type, MTTS 781 or 2829, limits) are in the spec; do not change them casually.

## Add an escape sequence or SGR code

Edit `ansi.ts`: `applySgr` handles SGR parameters, the state machine handles other sequences. Every other CSI sequence is consumed and dropped; CSI is capped by `MAX_CSI` and OSC by `MAX_OSC`, and an over-limit sequence is dropped and its remaining bytes are shown as ordinary text. Add a case in `packages/telnet/tests/ansi.test.ts`. If a new style field must show on screen, `renderTextRuns` in `packages/client/src/text-runs.ts` is the only place that turns it into HTML.

## How an OSC reaches a consumer

`AnsiParser` emits `{ kind: "osc", code, data }`. Inside `TelnetClient` (`packages/telnet/src/client.ts`), `MarkdownTracker` (`markdown.ts`) takes every OSC 67 sequence out of the stream (and drops it when Markdown is off) and turns it into `markdown-open`, `markdown-line`, `markdown-close` and `markdown-change` events. `TelnetMessageBuilder` (`telnet-messages.ts`) sees only those `markdown-*` events, never OSC 67 itself. Other OSC events pass through to the builder, which ignores them. OSC 8 is read inside the ANSI parser (see Links below).

## Markdown Text (OSC 67)

The number `67`, the variable name `MARKDOWN` and the version `1` each appear once, as `MARKDOWN_OSC`, `MARKDOWN_VARIABLE` and `MARKDOWN_VERSION` in `packages/telnet/src/constants.ts`; the standard is a draft, so nothing else writes them (tests may write the bytes).

- **Capability.** The `markdown` option of `TelnetClient` and the negotiator makes NEW-ENVIRON report the `MARKDOWN` user variable as `"1"` (`"0"` when off). The reader and the drawing layer are in place, so the web client turns it on.
- **Tracker.** `parseMarkdownSequence` reads one OSC 67 sequence (250 characters of data at most); `MarkdownTracker` follows modes (on, off, change), remembers up to 64 message names, and says which text belongs to which message.
- **Prompts.** While Markdown is on, a GA/EOR prompt is final: the line it ends is cut there, and nothing after it joins that line.
- **Link policy.** `MarkdownDrawer` and `renderMarkdownMessage` take a policy (`DrawerOptions`: the `"osc8"` policy must come with `telnetLinks`). `renderMuddown` uses `"muddown"` (game links become the page's own links). `/connect` sets `"osc8"` on its `MarkdownTranscript`, which gives each message's drawer its `telnetLinks`, for a telnet game: a Markdown destination goes through the same functions as an OSC 8 URI, so it becomes a keyed `span` only if it gives a link record; no `a` element or `href` is ever made. `"none"` still exists and makes no link.
- **Vectors.** The standard's vectors are in `packages/spec/standards/markdown-text/`. Three suites run them: `packages/parser/tests/` (the reader alone), `packages/telnet/tests/markdown-vectors.test.ts` (messages) and `packages/client/tests/markdown-vectors.test.ts` (end to end). The `testing` skill says what a new draft involves.
- **Stub scripts.** `packages/harness/src/telnet-scripts.ts` has `markdownScript(steps, value)` (negotiation that asks for `MARKDOWN` and expects `value` back, then your steps) and the byte helpers `MD_ON`, `MD_OFF`, `mdOn(parameters)` and `mdChange(parameters)`.

## Links (OSC 8 and Markdown links)

The link standard is in `packages/spec/standards/osc8-hyperlinks/osc8-hyperlinks.mediawiki` (a copy; do not edit it). Each `OSC_HYPERLINKS*` variable name appears once, in `LINK_FEATURES` in `packages/telnet/src/constants.ts` (tests may write the literals); `@muddown/client` re-exports it. The limits are constants beside it: 256 presets, 64 menu items, 16 levels of nesting, `delay` and `outputDelay` 0 to 86,400,000 ms. Past the preset or menu limit the extra is ignored; a `delay` or `outputDelay` outside its range is clamped; a configuration nested too deep is dropped whole. In each case the link still works.

### From sequence to click

1. **Negotiation.** `Negotiator` answers a NEW-ENVIRON request for the fifteen names with `"1"` for each feature the client was given and `"0"` for the rest, and remembers which names the game asked about. `TelnetSession` takes `links` (the feature list); `setLinks(on)` is the switch and sends `INFO` for the names the game asked about (all `"0"` while off).
2. **Stream.** `AnsiParser` (`ansi.ts`) gives every sequence that opens a link a key and emits `{ kind: "link"; key; uri; record }`. `readLink` (`packages/telnet/src/links.ts`, with `link-action.ts`, `link-config.ts`, `link-colors.ts`, `percent.ts`) turns the URI into a `LinkRecord` or `null`. A `preset:` sequence defines a preset (`definePreset`) and makes no link. Runs carry the key; presets clear when the connection closes.
3. **Messages.** `TelnetMessageBuilder` puts the records in a `links` table beside the lines: `meta.terminal.links` for terminal messages and `links` on a Markdown part. A run's `link` is a key into the table. `SPECIFICATION.md` §6.2.1 and §6.5 describe it.
4. **Drawing.** `renderTextRuns` and `MarkdownDrawer` wrap the runs of one link on one line in one element that carries only its class (`osc-link`, and `osc-link md-link` for a Markdown link) and the key (`data-link`). A Markdown task's box also gets the `data-link` of the first link in its text, so activating the box activates that link. The page then adds the role, Tab stop, look and ARIA from the engine's view (`ConnectLinks`). A link with no record is not wrapped.
5. **Engine.** `LinkEngine` (`packages/client/src/link-engine.ts`) has no DOM and takes a clock. The page tells it what happened (`seen`, `input`, `output`, `promptEnd`, `activate`, `openMenu`, `choose`, `setEnabled`, `close`, `forget`), asks for how a link looks and what it says (`view`, `menu`), and carries out the `LinkEffect`s it returns (`send`, `fill`, `open`, `menu`, `redraw`, `hide`, `show`).
6. **Page.** `ConnectLinks` (`apps/website/src/lib/connect-links.ts`) is the only code that touches the DOM for links. One listener on the output handles clicks and keys. `send` goes to the session like a typed line (echoed, not added to history), `fill` replaces the input line and moves focus to it, and `open` calls `window.open(url, "_blank", "noopener,noreferrer")`.

### The engine's rules

- **Activation** runs the standard's six steps in order: spoiler, disabled, selection, visibility, action, visited. The first activation of a spoiler only reveals it. A disabled link's action and menu do nothing; a spoiler still reveals.
- **Menus.** A link with a menu runs its first item on activation (a `local:` link opens the menu instead). A chosen item runs its own action and never a selection callback. `choose` never changes a selection; only activation does.
- **Selection.** Groups are kept per window. A link printed `selected: true` in an exclusive group clears the others (with a redraw). The callback adds `selected=true|false` to a `send:`/`prompt:` command (`selectionCallback`). A web or mail selection link still opens its address, with no callback; a `local:` one sends nothing.
- **Look.** The base style, then `any-link`, then the highest-priority state that both applies and has a style (reading 13). A link's own style colour wins over inner run colours (`!important` rules in `global.css`). The page's focus ring shows on a link focused from the keyboard (`:focus-visible`).
- **Visibility.** The page calls `output()` once for each envelope, then `seen()` once for each message that draws a link, when that message arrives (never on a redraw), and `promptEnd()` from `onPromptEnd`. The first prompt after a link is printed does not count. A link that arrives hidden keeps its space even with `wholeline`.
- **Switch and close.** With links off, or after the connection closes or a newer one starts, the links on screen keep their look but do nothing and are `aria-disabled="true"`. A spoiler can still be revealed. On close, timers stop and a link waiting to be shown is shown.
- **Accessibility.** The output is one Tab stop; Tab and Shift+Tab move between its links and folding-section summaries and wrap, and Escape returns to the input line (Escape first hides a focused link's tooltip, then leaves). A covered spoiler is a button named "Hidden text". Menu items are focusable and show the action as their description; grayed items cannot be chosen. A mail link's description lists every recipient (to, cc, bcc).

### Security rules and where each is met

| Rule | Where |
|------|-------|
| Only `send:`, `prompt:`, `local:`, `http:`, `https:` and `mailto:` give a link; every other scheme (`gmcp:`, `telnet:`, `ftp:`, MUDdown's `cmd:` and `go:`) is plain text | `readAction` in `packages/telnet/src/link-action.ts`; rows in `packages/telnet/tests/link-table.json` |
| A command with a control character is refused; a menu item with one is grayed | `CONTROL` and `readAction` in `link-action.ts`; `checkConfig` in `link-config.ts` |
| A web address must be an absolute `http://` or `https://` address with a host, and is kept as the parsed `URL.href`, so what is shown is what opens; mail is rebuilt from its parts; a recipient with `?`, `&`, `#` or a control character is refused | `readAction` in `link-action.ts` |
| Percent-decoding never throws | `packages/telnet/src/percent.ts` |
| Each link is checked once, at arrival; the raw URI travels only on two client events: `link`, for the Markdown vector harnesses (ruling P1), and `osc` (`{ kind: "osc", code: 8, data }`). `MarkdownTracker` and `TelnetClient` read only code 67 from `osc`, and `TelnetMessageBuilder` ignores every `osc` event, code 8 included. No message, drawing or engine call carries the raw URI, and a `ClientEvent` consumer must treat it as untrusted | `readLink` in `packages/telnet/src/links.ts` |
| Game text is escaped; no `a`, `href`, `title` or inline handler is made from a link; the element holds only its key | `renderTextRuns` in `packages/client/src/text-runs.ts`; `MarkdownDrawer` in `packages/client/src/markdown-html.ts` |
| The page sets everything else as text or as checked values: tooltip, menu, title, colours (`rgb()` from byte-checked numbers) | `apps/website/src/lib/connect-links.ts` (`paint`, the menu builder) |
| The client says honestly what a link does: invisible and reordering characters are shown as escapes, and a mail description lists every recipient | `honestText`, `describeAction` in `packages/telnet/src/link-text.ts` |
| A `local:` link never sends; a `gmcp:` link is never typed at the game | `run` in `packages/client/src/link-engine.ts`; `readAction` |
| Only the player activates | The engine acts only on calls the page makes from a click or key on that link (the listener in `connect-links.ts`) |
| Web and mail addresses open in a new tab with no opener and no referrer | `window.open(..., "noopener,noreferrer")` in `connect-links.ts` |
| Caps: sequence length, presets, menu items, nesting | `MAX_OSC` in `ansi.ts`; `MAX_PRESETS`, `MAX_MENU_ITEMS`, `MAX_CONFIG_DEPTH` in `constants.ts`, applied in `links.ts` and `link-config.ts` |
| Turning links off (`setLinks(false)`) ends an open link; a capability change is reported at once | `AnsiParser.setLinks` in `ansi.ts`; `TelnetClient.setLinks` in `client.ts` sends `INFO` |
| The page stores nothing, and opens only the game's WebSocket and, for a web or mail link, `window.open` | `apps/website/src/pages/connect.astro` (no storage or cookies; the only other request is the site layout's sign-in check) |

### Readings of the standard

Where the standard leaves room, the code follows these. Change one only with the owner.

1. A scheme is `^[a-z][a-z0-9+.-]*:` at the start of the URI, read in any letter case (RFC 3986 §3.1): `SEND:look` is a `send:` link. A `preset:` definition is still matched in lower case only.
2. Percent-decoding never throws: `%XX` triplets are decoded as UTF-8 one sequence at a time; a triplet that is not part of a valid sequence, and a `%` without two hex digits, stays as written.
3. A command with a control character (below U+0020, U+007F, U+0080 to U+009F) gives no record; a menu item with one is grayed out.
4. A menu item whose URI has the shape of an unsupported scheme is grayed out, not sent as a command. Only a URI that matches no scheme is a command.
5. `config` and `preset` are reserved only when reported; otherwise they stay in a web address.
6. Of several `config` (or `preset`) parameters, the first that counts is used.
7. Short names are expanded before a preset is merged, in the preset and in the link's own configuration. A full name beats its short name in one object.
8. An empty tooltip is no tooltip. A menu with no item at all is no menu; a menu of only grayed items is still a menu.
9. A `preset:` sequence ends any link already open; text up to its end sequence is plain text.
10. `setLinks(false)` ends an open link, and while links are off a sequence that opens a link opens none.
11. `delay` on a `conceal` link starts at the activation; it does not hide the link by itself.
12. A link that arrives hidden always keeps its space, even with `wholeline`; `wholeline` applies when a link that was showing hides.
13. A state applies only if the game gave it a style. The look is the base style, then `any-link`, then the highest-priority state that applies and has a style.
14. The link tables in an envelope are trusted as typed: they are built in the same process by `TelnetMessageBuilder`. A client that took them from a network would have to check them (`MarkdownTranscript.part` accepts a `ServerMessage`).

Also deliberate: on `send:`, `prompt:` and `local:` a `#` does not start a fragment; a `preset=` value is percent-decoded but a `preset:` definition's name is taken as written; line-style keywords match in any letter case; a mail link with a control character in a recipient is refused; a `local:` link with a menu, or one a click hides, has role `button`.

### Trying the demonstration script

`muddown-harness stub --script links` (`linksDemoScript` in `packages/harness/src/telnet-scripts.ts`) starts a stub that sends one invented room with one of every kind of link, each on a line that names it. Two working `send:look` links whose text is markup, one OSC 8 and one Markdown, come just before the hostile ones (`javascript:`, `data:`, `cmd:drop all`, `telnet:` and `send:a%0Ab`, in OSC 8 and Markdown forms), which end the room. It prints `{"wsUrl":"ws://localhost:<port>"}`. Build first (`npx turbo run build --filter=@muddown/harness... --filter=@muddown/website...`; the page needs the new `@muddown/telnet` and `@muddown/client`), then:

```bash
node packages/harness/dist/cli.js stub --script links
cd apps/website && npm run dev     # open /connect and enter the printed address
```

The stub plays its room and answers nothing, so a sent command only shows its echo. If the page does not answer its option request in time, the stub stops and prints why on stderr. Check by hand that the two markup links show their markup as text and send `look`, that the hostile lines show their text and do nothing, that Tab, Escape, the *Links* button and the menus work, and that hints hide at the prompt.

## Rules for untrusted output

Everything from a game is untrusted.

- Render from `meta.terminal` only. Never pass a terminal message to `renderMuddown`; its `muddown` field is only a fenced fallback (`terminalFallback`). The `terminal` envelope type is defined in `packages/shared` and in `SPECIFICATION.md` §6.5; §6.6 covers a server's text it did not write.
- Text reaches the page only through `textContent`, `renderTextRuns` (which runs `escapeHtml` on every run), or the steps of `MarkdownDrawer` (`markdown-html.ts`), which `applySteps` in `apps/website/src/lib/markdown-dom.ts` inserts with `insertAdjacentHTML`. `MarkdownDrawer` is the escaping boundary for Markdown: it escapes every text and attribute value, and leaf HTML comes only from it. Any other HTML string from a game is forbidden, and a change to the drawer's HTML is a security change.
- Only checked numbers go into a `style` attribute (`text-runs.ts` validates colour bytes and emits hex).
- A telnet game's links are never `a` elements and never carry an `href`; see Links above.
- Client notices (connection state, input hidden, errors) are `client-notice` rows, visibly distinct from game output.
- `connect.astro` uses no `localStorage`, `sessionStorage`, cookies, `fetch` or `XMLHttpRequest`.

## Stub game and `loginScript`

`@muddown/harness` has `startTelnetStub` (`telnet-stub.ts`): a WebSocket server that plays a hand-written script of steps `{ send }`, `{ expect, timeout? }`, `{ wait }`, `{ close }`, and exposes `url`, `connections()`, `received()`, `problems()` and `stop()`. `linksScript(steps, expected)` negotiates the link variables and expects the reply; `osc8`, `osc8Open` and `OSC8_END` build links. `loginScript({ name, password })` (`telnet-scripts.ts`) is a hand-written login: negotiation, a menu, a name, a password with echo off, a room. The suite is `packages/e2e/protocol/telnet-session.test.ts`; browser coverage is `packages/e2e/browser/connect.spec.ts`. Harness URLs use `localhost`, never `127.0.0.1`. See the `e2e-harness` skill for running.

## Stand-in relay

`muddown-harness relay --target <host:port> [--port <n>]` (`relay.ts`, `startRelay`) stands in for mudrelay: a WebSocket server on `localhost` that pipes to one fixed TCP destination chosen at start-up (nothing in a request can change it). It refuses a connection with 403 when the page's `Origin` is not on `localhost`, `127.0.0.1` or `[::1]`, so other sites cannot use it; a target may be an IPv6 address in brackets (`[::1]:4000`). It prints `{"wsUrl": ...}` and runs until SIGINT/SIGTERM. Use it to try the page against a real telnet game when no real relay is available.

## No captured game text

Never commit text captured from a real game. Stub scripts are written by hand. StickMUD's game repository is private: do not copy its paths, code, internals or text into this repo.
