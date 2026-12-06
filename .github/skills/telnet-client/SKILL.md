---
name: telnet-client
description: Use when working on the web client's telnet support (packages/telnet, TelnetSession and terminal text in packages/client, the /connect page), adding a telnet option, escape sequence or colour code, handling an OSC sequence, rendering game output, or testing against the stub game or relay.
---

# Telnet Client Skill

The web client plays telnet games over a WebSocket relay (first target: StickMUD, via [StickMUD/mudrelay#1](https://github.com/StickMUD/mudrelay/issues/1)). Design: [docs/superpowers/specs/2026-12-06-telnet-web-client-design.md](../../../docs/superpowers/specs/2026-12-06-telnet-web-client-design.md). Plan: [docs/superpowers/plans/2026-12-06-telnet-web-client.md](../../../docs/superpowers/plans/2026-12-06-telnet-web-client.md). This is project 1 of 6 (see Phase 12 of `PROJECT_PLAN.md`).

## The four stages

`packages/telnet` is pure TypeScript: no DOM, no Node built-ins, no timers, no runtime imports. Bytes are `Uint8Array`. Its only outside import is `import type` from `@muddown/shared`. `TelnetClient` (`client.ts`) chains the stages and emits `send`, `line`, `prompt`, `echo`, `bell` and `osc` events.

| Stage | File | Job |
|-------|------|-----|
| Telnet parser | `parser.ts` (`TelnetParser`) | Bytes to text, commands, option requests, subnegotiations; same result however the stream is chunked |
| Negotiator | `negotiator.ts` (`Negotiator`) | Per-option on/off state; a repeat of the last request for an option is ignored (the client never asks first), answers from a table; TTYPE/MTTS, NAWS, NEW-ENVIRON, CHARSET; ECHO and EOR (accepted when the game offers them) |
| Decoder | `decoder.ts` (`TolerantDecoder`, `encodeLine`) | Text bytes to strings in the negotiated encoding; tolerant of bad bytes |
| Colour codes and lines | `ansi.ts` (`AnsiParser`), `lines.ts` (`LineAssembler`) | SGR to styled `TextRun`s; runs to lines and prompts |

`packages/client` adds `telnet-session.ts` (`TelnetSession`: WebSocket, subprotocols from `TELNET_SUBPROTOCOLS`, quiet-period batching), `terminal-message.ts` (`buildTerminalMessage`), `text-runs.ts` (`renderTextRuns`, `paletteHex`) and `game-address.ts` (`parseGameAddress`). `apps/website/src/pages/connect.astro` is the page.

## Enable or refuse a telnet option

The table is `OPTIONS` in `negotiator.ts`: `local: true` answers `DO` with `WILL`, `remote: true` answers `WILL` with `DO`. An option not in the table is refused. Add or remove an entry, then extend `packages/telnet/tests/negotiator.test.ts` (subnegotiation bodies go in `negotiator-subs.test.ts`). An option with a subnegotiation also needs a handler in `Negotiator`. Never promise a capability the client cannot keep (no `OSC_HYPERLINKS*` or `MARKDOWN` NEW-ENVIRON variables yet). The exact values (client name, terminal type, MTTS 781 or 2829, limits) are in the spec; do not change them casually.

## Add an escape sequence or SGR code

Edit `ansi.ts`: `applySgr` handles SGR parameters, the state machine handles other sequences. Every other CSI sequence is consumed and dropped; CSI is capped by `MAX_CSI` and OSC by `MAX_OSC`, and an over-limit sequence is dropped and its remaining bytes are shown as ordinary text. Add a case in `packages/telnet/tests/ansi.test.ts`. If a new style field must show on screen, `renderTextRuns` in `packages/client/src/text-runs.ts` is the only place that turns it into HTML.

## How an OSC reaches a consumer

`AnsiParser` emits `{ kind: "osc", code, data }`; `TelnetClient` forwards it unchanged. `TelnetSession` currently ignores it (`case "osc"` in its event switch). Later projects in `PROJECT_PLAN.md`'s telnet phase (OSC 67, OSC 8) attach there. Today the text an OSC 8 link wraps shows as ordinary text.

## Rules for untrusted output

Everything from a game is untrusted.

- Render from `meta.terminal` only. Never pass a terminal message to `renderMuddown`; its `muddown` field is only a fenced fallback (`terminalFallback`). The `terminal` envelope type is defined in `packages/shared` and is not yet in `SPECIFICATION.md`.
- Text reaches the page only through `textContent` or `renderTextRuns` (which runs `escapeHtml` on every run); assigning any other string to `innerHTML` is forbidden.
- Only checked numbers go into a `style` attribute (`text-runs.ts` validates colour bytes and emits hex).
- No links are made from game text.
- Client notices (connection state, input hidden, errors) are `client-notice` rows, visibly distinct from game output.
- `connect.astro` uses no `localStorage`, `sessionStorage`, cookies, `fetch` or `XMLHttpRequest`.

## Stub game and `loginScript`

`@muddown/harness` has `startTelnetStub` (`telnet-stub.ts`): a WebSocket server that plays a hand-written script of steps `{ send }`, `{ expect, timeout? }`, `{ wait }`, `{ close }`, and exposes `url`, `connections()`, `received()`, `problems()` and `stop()`. `loginScript({ name, password })` (`telnet-scripts.ts`) is a hand-written login: negotiation, a menu, a name, a password with echo off, a room. The suite is `packages/e2e/protocol/telnet-session.test.ts`; browser coverage is `packages/e2e/browser/connect.spec.ts`. Harness URLs use `localhost`, never `127.0.0.1`. See the `e2e-harness` skill for running.

## Stand-in relay

`muddown-harness relay --target <host:port> [--port <n>]` (`relay.ts`, `startRelay`) stands in for mudrelay: a WebSocket server on `localhost` that pipes to one fixed TCP destination chosen at start-up (nothing in a request can change it). It refuses a connection with 403 when the page's `Origin` is not on `localhost`, `127.0.0.1` or `[::1]`, so other sites cannot use it; a target may be an IPv6 address in brackets (`[::1]:4000`). It prints `{"wsUrl": ...}` and runs until SIGINT/SIGTERM. Use it to try the page against a real telnet game when no real relay is available.

## No captured game text

Never commit text captured from a real game. Stub scripts are written by hand. StickMUD's game repository is private: do not copy its paths, code, internals or text into this repo.
