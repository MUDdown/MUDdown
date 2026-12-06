# Telnet Games in the Web Client Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A player opens `/connect` on the website, picks a listed game or types a `wss://` address, and plays a telnet game in coloured fixed-width text.

**Architecture:** A new DOM-free package, `@muddown/telnet`, turns a telnet byte stream into styled lines and prompts in four stages (telnet parser, negotiator, decoder, text and line stage). `TelnetSession` in `@muddown/client` carries the bytes over a binary WebSocket and emits `TerminalMessage`s, which the new page renders from data, never from markup. A scripted stub game in the harness stands in for a real game in the protocol and browser suites.

**Tech Stack:** TypeScript (strict, ES2022, ESM), Node 22+ (global `WebSocket`), vitest 5, `ws` (harness only), Astro 7, `@playwright/test` (Chromium), Turborepo, nginx.

**Spec:** `docs/superpowers/specs/2026-12-06-telnet-web-client-design.md` — read it before any task.

## Global Constraints

- TypeScript strict; `import type` for type-only imports; `node:` prefix for built-ins; `.js` extensions in relative imports; no `any`; no `as` where a type guard works; discriminated unions over optional fields for variants.
- `packages/telnet` has no DOM use, no Node built-ins, no timers and no runtime dependencies. Its only import outside itself is `import type` from `@muddown/shared`. Bytes are `Uint8Array`.
- No new runtime dependencies anywhere. No code copied from Mudlet or mudlet-web (GPL).
- No captured game text is committed. Stub scripts are written by hand; StickMUD is a private repository.
- A terminal message is rendered from `meta.terminal` only. Never pass one to `renderMuddown`.
- Do not change `apps/website/src/pages/play.astro`, `packages/server/src`, `packages/bridge`, or `packages/spec`.
- `connect.astro`'s own script uses no `localStorage`, no `sessionStorage`, no cookies, no `fetch` and no `XMLHttpRequest`.
- Exact values: client name `MUDdown`; terminal type `XTERM-TRUECOLOR`; MTTS `781` on `ws://`, `2829` on `wss://`; subprotocols, in order, `telnet.mudstandards.org`, `telnet`, `binary`; quiet period 250 ms; at most 200 lines per message; scrollback 5,000 lines; line limit 8,192 characters; subnegotiation limit 65,536 bytes; OSC limit 65,536 characters; CSI limit 256 characters; minimum size 20 columns by 10 rows.
- Harness URLs use the host `localhost`, never `127.0.0.1`.
- Every commit uses `git commit -s`. No `Co-Authored-By` trailers, no "Generated with" footers, in commits or pull requests.
- Never run `git push --force`, `git reset --hard`, `git clean -f`, `git restore .`, `git checkout .`, `git branch -D`, or `--no-verify`.
- A failing test may not be made to pass by skipping it, retrying it, adding a sleep, loosening its assertion, or declaring its error as expected. Three failed attempts at one failure: stop and ask the owner.
- Work happens in the worktree `.claude/worktrees/telnet-web-client`. Each layer is its own branch, created from the previous layer's branch: `telnet/protocol` → `telnet/text` → `telnet/session` → `telnet/harness` → `telnet/connect-page` → `telnet/docs`. Do not push; Task 20 handles shipping.
- Run `npm run test:all` before the last commit of each layer.

## Review Focus

Failure modes the spec implies that are most likely to bite a player. Each has a test in the task named.

1. **A sequence is cut by a frame boundary.** An `IAC` sequence, an escape sequence or a multi-byte character split across two WebSocket frames at any byte gives the same output as when it arrives whole. (Tasks 1, 4, 5)
2. **A game sends text that looks like markup.** `<script>`, `<img onerror>`, `[x](cmd:drop all)`, `:::room` and a line of backticks all appear as literal text; the output contains no `a`, `script` or `img` element. (Tasks 8, 9, 16)
3. **The connection drops, or the game never sends `WONT ECHO`, while input is hidden.** The password is never echoed or stored in history, and when the connection closes the input returns to visible and is emptied. (Tasks 11, 16)
4. **The endpoint does not select a subprotocol, or nothing is listening.** The first case connects on the second attempt; the second reports one close with `opened: false` and does not hang or loop. (Tasks 11, 14)
5. **A game floods the client.** A line with no end is broken at the limit, an unterminated OSC is abandoned at its limit and the text after it still shows, and the scrollback never holds more than 5,000 lines. (Tasks 5, 6, 16)

---

## Layer 1 — Telnet protocol (branch `telnet/protocol`)

### Task 1: Package scaffold and telnet parser

**Files:**
- Create: `packages/telnet/package.json`, `tsconfig.json`, `src/constants.ts`, `src/parser.ts`, `src/index.ts`
- Test: `packages/telnet/tests/parser.test.ts`

**Interfaces:**
- Produces: package `@muddown/telnet`, copied from `packages/parser/package.json` and `tsconfig.json` with the name and description changed (description: `Telnet client protocol and terminal text for MUDdown clients`). Version `0.1.0`. Dependency `@muddown/shared: "*"`, dev dependency `vitest`.
- Produces in `src/constants.ts`:
  - `IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, GA = 249, NOP = 241, SE = 240, EOR = 239`
  - `OPT_ECHO = 1, OPT_SGA = 3, OPT_TTYPE = 24, OPT_EOR = 25, OPT_NAWS = 31, OPT_NEW_ENVIRON = 39, OPT_CHARSET = 42`
  - `TELNET_CLIENT_NAME = "MUDdown"`, `TELNET_CLIENT_VERSION = "0.1.0"`, `TELNET_TERMINAL_TYPE = "XTERM-TRUECOLOR"`
  - `MAX_SUBNEGOTIATION = 65536`
- Produces in `src/parser.ts`:

```ts
export type NegotiationVerb = typeof WILL | typeof WONT | typeof DO | typeof DONT;
export type TelnetEvent =
  | { kind: "data"; bytes: Uint8Array }
  | { kind: "command"; command: number }
  | { kind: "negotiate"; verb: NegotiationVerb; option: number }
  | { kind: "subnegotiation"; option: number; data: Uint8Array };
export class TelnetParser { push(chunk: Uint8Array): TelnetEvent[] }
```

Rules:
- `IAC IAC` is one data byte, 255.
- `IAC` + `WILL`/`WONT`/`DO`/`DONT` + option is a `negotiate` event.
- `IAC SB <option> … IAC SE` is a `subnegotiation` event; inside it `IAC IAC` is the byte 255.
- Inside a subnegotiation, `IAC` followed by anything other than `SE` or `IAC` abandons the subnegotiation (no event) and that command is then processed normally.
- A subnegotiation whose data passes `MAX_SUBNEGOTIATION` is dropped: no event, and the parser keeps consuming to its `IAC SE`.
- `IAC` + any other byte is a `command` event.
- State carries across `push` calls. Where data events are split is not part of the contract.

- [ ] **Step 1: Create the branch** — `git switch -c telnet/protocol`, from the worktree branch as it stands. That branch already carries the commits for the design and this plan, so they ship in the first pull request.

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { TelnetParser } from "../src/parser.js";
import type { TelnetEvent } from "../src/parser.js";
import { DO, EOR, GA, IAC, MAX_SUBNEGOTIATION, SB, SE, TELNET_CLIENT_VERSION, WILL } from "../src/constants.js";
import { readFileSync } from "node:fs";

const bytes = (...parts: (number | string)[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "number" ? [p] : [...p].map((c) => c.charCodeAt(0)))));

/** Join adjacent data events so a comparison does not depend on where chunks were cut. */
function merge(events: TelnetEvent[]): TelnetEvent[] {
  const out: TelnetEvent[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (e.kind === "data" && last?.kind === "data") {
      out[out.length - 1] = { kind: "data", bytes: Uint8Array.from([...last.bytes, ...e.bytes]) };
    } else out.push(e);
  }
  return out;
}
const parse = (...chunks: Uint8Array[]): TelnetEvent[] => {
  const p = new TelnetParser();
  return merge(chunks.flatMap((c) => p.push(c)));
};

const SAMPLE = bytes("ab", IAC, WILL, 201, "c", IAC, SB, 24, 1, IAC, SE, IAC, IAC, IAC, GA, "d", IAC, SB, 39, 0, IAC, IAC, 1, IAC, SE, IAC, EOR);
const EXPECTED: TelnetEvent[] = [
  { kind: "data", bytes: bytes("ab") },
  { kind: "negotiate", verb: WILL, option: 201 },
  { kind: "data", bytes: bytes("c") },
  { kind: "subnegotiation", option: 24, data: bytes(1) },
  { kind: "data", bytes: bytes(255) },
  { kind: "command", command: GA },
  { kind: "data", bytes: bytes("d") },
  { kind: "subnegotiation", option: 39, data: bytes(0, 255, 1) },
  { kind: "command", command: EOR },
];

describe("TelnetParser", () => {
  it("parses data, commands, option requests and subnegotiations", () => expect(parse(SAMPLE)).toEqual(EXPECTED));
  it("gives the same events wherever the stream is cut", () => {
    for (let i = 1; i < SAMPLE.length; i++) {
      expect(parse(SAMPLE.subarray(0, i), SAMPLE.subarray(i)), `cut at ${i}`).toEqual(EXPECTED);
    }
  });
  it("gives the same events one byte at a time", () => {
    expect(parse(...[...SAMPLE].map((b) => bytes(b)))).toEqual(EXPECTED);
  });
  it("abandons a subnegotiation interrupted by another command", () => {
    expect(parse(bytes(IAC, SB, 24, 1, IAC, DO, 31, "x"))).toEqual([
      { kind: "negotiate", verb: DO, option: 31 },
      { kind: "data", bytes: bytes("x") },
    ]);
  });
  it("drops an oversized subnegotiation and carries on", () => {
    const big = new Uint8Array(MAX_SUBNEGOTIATION + 1).fill(65);
    expect(parse(bytes(IAC, SB, 39), big, bytes(IAC, SE, "ok"))).toEqual([{ kind: "data", bytes: bytes("ok") }]);
  });
  it("keeps the version constant in step with package.json", () => {
    const pkg: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(pkg).toMatchObject({ version: TELNET_CLIENT_VERSION });
  });
});
```

- [ ] **Step 3: Run to verify failure** — `npm install` at the repo root, then `cd packages/telnet && npx vitest run` → FAIL (module missing).

- [ ] **Step 4: Implement `constants.ts` and `TelnetParser`; export both modules from `src/index.ts`.**

- [ ] **Step 5: Verify** — `npx turbo run build test --filter=@muddown/telnet` → PASS.

- [ ] **Step 6: Commit** — `git add packages/telnet package-lock.json && git commit -s -m "feat(telnet): package scaffold and telnet stream parser"`

### Task 2: Negotiator — option table, terminal type, window size, echo

**Files:**
- Create: `packages/telnet/src/negotiator.ts`
- Test: `packages/telnet/tests/negotiator.test.ts`

**Interfaces:**
- Consumes: `TelnetEvent`, constants (Task 1).
- Produces:

```ts
export interface NegotiatorOptions {
  clientName: string;
  clientVersion: string;
  terminalType: string;
  secure: boolean;
  cols: number;
  rows: number;
}
export type Encoding = "utf-8" | "latin1";
export type NegotiatorEffect =
  | { kind: "send"; bytes: Uint8Array }
  | { kind: "echo"; hidden: boolean }
  | { kind: "charset"; encoding: Encoding };
export function mttsValue(secure: boolean): number;   // 781, or 2829 when secure
export class Negotiator {
  constructor(options: NegotiatorOptions);
  handle(event: Exclude<TelnetEvent, { kind: "data" }>): NegotiatorEffect[];
  resize(cols: number, rows: number): NegotiatorEffect[];
}
```

Answers (the table is data: one entry per option, so a later project enables an option by changing its entry):

| Received | Reply | Also |
|----------|-------|------|
| `DO TTYPE` | `WILL TTYPE` | |
| `SB TTYPE 1 SE` | `SB TTYPE 0 <name> SE` | names in turn: `clientName`, `terminalType`, `MTTS <n>`, then `MTTS <n>` for every later request |
| `DO NAWS` | `WILL NAWS`, then `SB NAWS <cols hi> <cols lo> <rows hi> <rows lo> SE` | a size byte of 255 is doubled |
| `DO NEW-ENVIRON` | `WILL NEW-ENVIRON` | Task 3 |
| `WILL CHARSET` | `DO CHARSET` | Task 3 |
| `DO CHARSET` | `WONT CHARSET` | the client never asks first |
| `WILL ECHO` | `DO ECHO` | effect `echo`, `hidden: true` |
| `WONT ECHO` | `DONT ECHO` | effect `echo`, `hidden: false` |
| `DO ECHO` | `WONT ECHO` | |
| `WILL EOR` | `DO EOR` | |
| `WILL SGA` | `DONT SGA` | |
| any other `WILL x` | `DONT x` | |
| any other `DO x` | `WONT x` | |
| `WONT x` / `DONT x` for an option not enabled | nothing | |

- A request identical to the last one received for that option and direction gets no reply and no effect. (`WILL ECHO`, `WONT ECHO`, `WILL ECHO` is three different requests in a row and each is answered.)
- `resize` clamps to at least 20 by 10 and at most 65,535, remembers the size, and sends the NAWS subnegotiation only if NAWS has been agreed.
- The last row wins over the `WONT ECHO` row: a `WONT ECHO` when ECHO was never enabled gets no reply and no effect.
- `command` events produce no effects.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { Negotiator, mttsValue } from "../src/negotiator.js";
import type { NegotiatorEffect } from "../src/negotiator.js";
import { DO, DONT, IAC, SB, SE, WILL, WONT } from "../src/constants.js";

const bytes = (...parts: (number | string)[]): number[] =>
  parts.flatMap((p) => (typeof p === "number" ? [p] : [...p].map((c) => c.charCodeAt(0))));
const make = (over: Partial<ConstructorParameters<typeof Negotiator>[0]> = {}) =>
  new Negotiator({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: false, cols: 80, rows: 24, ...over });
const sent = (effects: NegotiatorEffect[]): number[] =>
  effects.flatMap((e) => (e.kind === "send" ? [...e.bytes] : []));
const ask = (n: Negotiator, verb: 251 | 252 | 253 | 254, option: number) => n.handle({ kind: "negotiate", verb, option });
const sub = (n: Negotiator, option: number, ...data: number[]) =>
  n.handle({ kind: "subnegotiation", option, data: Uint8Array.from(data) });

describe("mttsValue", () => {
  it("is 781 without TLS and 2829 with", () => {
    expect(mttsValue(false)).toBe(781);
    expect(mttsValue(true)).toBe(2829);
  });
});

describe("Negotiator", () => {
  it("agrees to TTYPE and walks the three names, repeating the last", () => {
    const n = make({ secure: true });
    expect(sent(ask(n, DO, 24))).toEqual([IAC, WILL, 24]);
    const reply = (text: string) => bytes(IAC, SB, 24, 0, text, IAC, SE);
    expect(sent(sub(n, 24, 1))).toEqual(reply("MUDdown"));
    expect(sent(sub(n, 24, 1))).toEqual(reply("XTERM-TRUECOLOR"));
    expect(sent(sub(n, 24, 1))).toEqual(reply("MTTS 2829"));
    expect(sent(sub(n, 24, 1))).toEqual(reply("MTTS 2829"));
  });
  it("agrees to NAWS and sends the size", () => {
    expect(sent(ask(make(), DO, 31))).toEqual([IAC, WILL, 31, IAC, SB, 31, 0, 80, 0, 24, IAC, SE]);
  });
  it("doubles a size byte of 255 and clamps small sizes", () => {
    const n = make();
    ask(n, DO, 31);
    expect(sent(n.resize(255, 5))).toEqual([IAC, SB, 31, 0, 255, 255, 0, 10, IAC, SE]);
  });
  it("sends no size before NAWS is agreed", () => expect(make().resize(100, 40)).toEqual([]));
  it("reports hidden input on WILL ECHO and visible on WONT ECHO, every time", () => {
    const n = make();
    for (let i = 0; i < 2; i++) {
      expect(ask(n, WILL, 1)).toEqual([{ kind: "send", bytes: Uint8Array.from([IAC, DO, 1]) }, { kind: "echo", hidden: true }]);
      expect(ask(n, WONT, 1)).toEqual([{ kind: "send", bytes: Uint8Array.from([IAC, DONT, 1]) }, { kind: "echo", hidden: false }]);
    }
  });
  it.each([
    ["DO ECHO", DO, 1, [IAC, WONT, 1]],
    ["WILL EOR", WILL, 25, [IAC, DO, 25]],
    ["WILL SGA", WILL, 3, [IAC, DONT, 3]],
    ["DO CHARSET", DO, 42, [IAC, WONT, 42]],
    ["WILL GMCP", WILL, 201, [IAC, DONT, 201]],
    ["WILL MXP", WILL, 91, [IAC, DONT, 91]],
    ["WILL MSP", WILL, 90, [IAC, DONT, 90]],
    ["WILL MSSP", WILL, 70, [IAC, DONT, 70]],
    ["DO LINEMODE", DO, 34, [IAC, WONT, 34]],
  ] as const)("answers %s", (_label, verb, option, reply) => expect(sent(ask(make(), verb, option))).toEqual([...reply]));
  it("does not answer the same request twice", () => {
    const n = make();
    ask(n, WILL, 201);
    expect(ask(n, WILL, 201)).toEqual([]);
  });
  it("stays silent on WONT and DONT for options it never enabled", () => {
    const n = make();
    expect(ask(n, WONT, 201)).toEqual([]);
    expect(ask(n, DONT, 24)).toEqual([]);
  });
});
```

- [ ] **Step 2: Run to verify failure** — `cd packages/telnet && npx vitest run tests/negotiator.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `Negotiator` and `mttsValue`; export from `src/index.ts`.** MTTS bits: 1 + 4 + 8 + 256 + 512, plus 2048 when `secure`.
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/telnet` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(telnet): option negotiation, terminal type, window size, echo"`

### Task 3: Negotiator — NEW-ENVIRON and CHARSET

**Files:**
- Modify: `packages/telnet/src/negotiator.ts`
- Test: `packages/telnet/tests/negotiator-subs.test.ts`

**Interfaces:**
- Consumes: `Negotiator` (Task 2).
- Produces: no new exports. `handle` now answers these subnegotiations.

NEW-ENVIRON (codes: `IS` 0, `SEND` 1, `VAR` 0, `VALUE` 1, `ESC` 2, `USERVAR` 3):
- The client's variables, in this order: `CLIENT_NAME`, `CLIENT_VERSION`, `CHARSET`, `MTTS`, `TERMINAL_TYPE`. All are sent as `VAR`, as the MNES text shows. `CHARSET` is `UTF-8` unless CHARSET negotiation settled on something else, in which case it is that name. `MTTS` is the decimal number.
- `SB 39 SEND SE`, or `SB 39 SEND VAR SE`, or `SB 39 SEND VAR USERVAR SE`: reply `SB 39 IS` + every variable as `VAR <name> VALUE <value>` + `SE`.
- A `SEND` naming variables: reply with exactly those, in the order asked. A known name gets `VAR <name> VALUE <value>`; an unknown `VAR` name gets `VAR <name>` with no value; a `USERVAR` name gets `USERVAR <name>` with no value (RFC 1572).
- No `OSC_HYPERLINKS*` or `MARKDOWN` variable is ever sent.

CHARSET (codes: `REQUEST` 1, `ACCEPTED` 2, `REJECTED` 3):
- A request is `SB 42 1 <sep><name><sep><name>… SE`: the first byte after `REQUEST` is the separator. If the data after `REQUEST` starts with `[TTABLE]` and one version byte, skip those nine bytes first.
- Compare names case-insensitively. Choose the first of `UTF-8`, `ISO-8859-1`, `US-ASCII` that was offered.
- Reply `SB 42 2 <name as offered> SE` and an effect: `utf-8` for `UTF-8`, `latin1` for the other two.
- None offered: reply `SB 42 3 SE` and no effect.

- [ ] **Step 1: Write the failing tests** (same helpers as Task 2's file; copy them)

```ts
const env = (...parts: (number | string)[]) => bytes(IAC, SB, 39, ...parts, IAC, SE);

describe("NEW-ENVIRON", () => {
  const ALL = env(0, 0, "CLIENT_NAME", 1, "MUDdown", 0, "CLIENT_VERSION", 1, "0.1.0", 0, "CHARSET", 1, "UTF-8",
    0, "MTTS", 1, "781", 0, "TERMINAL_TYPE", 1, "XTERM-TRUECOLOR");
  it("agrees and answers an empty SEND with every variable", () => {
    const n = make();
    expect(sent(ask(n, DO, 39))).toEqual([IAC, WILL, 39]);
    expect(sent(sub(n, 39, 1))).toEqual(ALL);
  });
  it.each([[[1, 0]], [[1, 0, 3]]])("treats SEND %j as a request for everything", (data) => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, ...data))).toEqual(ALL);
  });
  it("answers a named SEND with exactly those names, valueless when unknown", () => {
    const n = make();
    ask(n, DO, 39);
    expect(sent(sub(n, 39, ...bytes(1, 0, "MTTS", 0, "NOPE", 3, "OSC_HYPERLINKS")))).toEqual(
      env(0, 0, "MTTS", 1, "781", 0, "NOPE", 3, "OSC_HYPERLINKS"),
    );
  });
});

describe("CHARSET", () => {
  const request = (text: string) => bytes(1, text);
  it("accepts UTF-8 when offered, whatever the order or case", () => {
    const n = make();
    expect(sent(ask(n, WILL, 42))).toEqual([IAC, DO, 42]);
    expect(sub(n, 42, ...request(" ISO-8859-1 utf-8 US-ASCII"))).toEqual([
      { kind: "send", bytes: Uint8Array.from(bytes(IAC, SB, 42, 2, "utf-8", IAC, SE)) },
      { kind: "charset", encoding: "utf-8" },
    ]);
  });
  it("falls back to ISO-8859-1, then US-ASCII, as latin1", () => {
    const a = make(); ask(a, WILL, 42);
    expect(sub(a, 42, ...request(";US-ASCII;ISO-8859-1"))).toEqual([
      { kind: "send", bytes: Uint8Array.from(bytes(IAC, SB, 42, 2, "ISO-8859-1", IAC, SE)) },
      { kind: "charset", encoding: "latin1" },
    ]);
    const b = make(); ask(b, WILL, 42);
    expect(sub(b, 42, ...request(" US-ASCII")).at(-1)).toEqual({ kind: "charset", encoding: "latin1" });
  });
  it("rejects a request with nothing it knows", () => {
    const n = make(); ask(n, WILL, 42);
    expect(sub(n, 42, ...request(" KOI8-R BIG5"))).toEqual([{ kind: "send", bytes: Uint8Array.from([IAC, SB, 42, 3, IAC, SE]) }]);
  });
  it("skips a [TTABLE] prefix", () => {
    const n = make(); ask(n, WILL, 42);
    expect(sub(n, 42, ...bytes(1, "[TTABLE]", 1, " UTF-8")).at(-1)).toEqual({ kind: "charset", encoding: "utf-8" });
  });
  it("reports the settled charset in NEW-ENVIRON", () => {
    const n = make(); ask(n, WILL, 42); ask(n, DO, 39);
    sub(n, 42, ...request(" ISO-8859-1"));
    expect(sent(sub(n, 39, ...bytes(1, 0, "CHARSET")))).toEqual(env(0, 0, "CHARSET", 1, "ISO-8859-1"));
  });
});
```

- [ ] **Step 2: Run to verify failure** — `npx vitest run tests/negotiator-subs.test.ts` → FAIL (empty replies).
- [ ] **Step 3: Implement the two subnegotiation handlers.**
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/telnet` → PASS, then `npm run test:all` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(telnet): NEW-ENVIRON and CHARSET negotiation"`

---

## Layer 2 — Text (branch `telnet/text`)

### Task 4: Run types and the decoder

**Files:**
- Modify: `packages/shared/src/index.ts` (append the three types)
- Create: `packages/telnet/src/decoder.ts`
- Test: `packages/telnet/tests/decoder.test.ts`

**Interfaces:**
- Produces in `@muddown/shared`: `Color`, `TextStyle`, `TextRun`, exactly as written in the spec's Layer 1.
- Produces in `src/decoder.ts`:

```ts
export class TolerantDecoder {
  setEncoding(encoding: Encoding): void;        // starts as "utf-8"
  decode(bytes: Uint8Array): string;
}
export function encodeLine(text: string, encoding: Encoding): Uint8Array;
```

- `utf-8` mode: valid UTF-8 decodes normally. Any byte that cannot be part of a valid sequence (a stray continuation byte, a lead byte not followed by the right continuation bytes, an overlong form, `0xF8`–`0xFF`) decodes as the Latin-1 character with that byte's value. An incomplete but still-possible sequence at the end of a chunk is held for the next call.
- `latin1` mode: each byte is the character with that value. Switching modes first releases any held bytes as Latin-1.
- `encodeLine` appends `CR LF`. In `utf-8` it is plain UTF-8. In `latin1`, a character above U+00FF becomes `?`, and a 255 byte is doubled.

- [ ] **Step 1: Create the branch** — `git switch -c telnet/text`

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { TolerantDecoder, encodeLine } from "../src/decoder.js";

const u8 = (...b: number[]) => Uint8Array.from(b);
const all = (...chunks: Uint8Array[]) => { const d = new TolerantDecoder(); return chunks.map((c) => d.decode(c)).join(""); };

describe("TolerantDecoder", () => {
  it("decodes UTF-8", () => expect(all(u8(0x63, 0x61, 0x66, 0xc3, 0xa9))).toBe("café"));
  it("reads an invalid byte as Latin-1", () => expect(all(u8(0x63, 0x61, 0x66, 0xe9, 0x21))).toBe("café!"));
  it("reads a lead byte without its continuation as Latin-1", () => expect(all(u8(0xc3, 0x41))).toBe("ÃA"));
  it("reads an overlong form as Latin-1", () => expect(all(u8(0xc0, 0x80))).toBe("À\u0080"));
  it("joins a character split across chunks", () => {
    const emoji = u8(0xf0, 0x9f, 0x98, 0x80);
    for (let i = 1; i < 4; i++) expect(all(emoji.subarray(0, i), emoji.subarray(i)), `cut at ${i}`).toBe("😀");
  });
  it("releases held bytes as Latin-1 when the next chunk does not continue them", () => {
    expect(all(u8(0xc3), u8(0x41))).toBe("ÃA");
  });
  it("decodes every byte as itself in latin1 mode", () => {
    const d = new TolerantDecoder();
    d.setEncoding("latin1");
    expect(d.decode(u8(0xc3, 0xa9))).toBe("Ã©");
  });
});

describe("encodeLine", () => {
  it("encodes UTF-8 and ends with CR LF", () => expect([...encodeLine("é", "utf-8")]).toEqual([0xc3, 0xa9, 13, 10]));
  it("encodes Latin-1, doubling 255 and replacing what does not fit", () => {
    expect([...encodeLine("éÿ€", "latin1")]).toEqual([0xe9, 255, 255, 0x3f, 13, 10]);
  });
  it("sends an empty line as CR LF", () => expect([...encodeLine("", "utf-8")]).toEqual([13, 10]));
});
```

- [ ] **Step 3: Run to verify failure** — `cd packages/telnet && npx vitest run tests/decoder.test.ts` → FAIL (module missing).
- [ ] **Step 4: Add the types to `packages/shared/src/index.ts`; implement the decoder; export from `src/index.ts`.** `Encoding` is already exported from `negotiator.ts`; import it from there.
- [ ] **Step 5: Verify** — `npx turbo run build test --filter=@muddown/telnet` → PASS.
- [ ] **Step 6: Commit** — `git add packages/shared packages/telnet && git commit -s -m "feat(telnet): text run types and a UTF-8 decoder with Latin-1 fallback"`

### Task 5: Colour and escape sequences

**Files:**
- Create: `packages/telnet/src/ansi.ts`
- Test: `packages/telnet/tests/ansi.test.ts`

**Interfaces:**
- Consumes: `TextStyle`, `Color` (Task 4).
- Produces:

```ts
export const MAX_OSC = 65536;
export const MAX_CSI = 256;
export type AnsiEvent =
  | { kind: "text"; text: string; style: TextStyle | undefined }
  | { kind: "newline" }
  | { kind: "tab" }
  | { kind: "bell" }
  | { kind: "osc"; code: number; data: string };
export class AnsiParser { push(text: string): AnsiEvent[] }
```

- `style` is `undefined` when every attribute is at its default. Style persists across `push` calls and across newlines until changed.
- `LF` → `newline`. `TAB` → `tab`. `BEL` outside an OSC → `bell`. `CR`, every other character below U+0020, U+007F, and U+0080–U+009F are dropped.
- SGR (`ESC [ … m`); parameters are separated by `;`, and a parameter may carry `:` sub-parameters:

| Code | Effect |
|------|--------|
| `0` or empty | everything to default |
| `1` / `2` | bold / faint; `22` clears both |
| `3` / `23` | italic on / off |
| `4`, `4:1`–`4:5`, `21` / `24`, `4:0` | underline on / off |
| `5`, `6`, `25`, `8`, `28` | accepted, no effect |
| `7` / `27` | inverse on / off |
| `9` / `29` | strike on / off |
| `53` / `55` | overline on / off |
| `30`–`37`, `90`–`97` | foreground palette 0–7, 8–15 |
| `40`–`47`, `100`–`107` | background palette 0–7, 8–15 |
| `38;5;n`, `38:5:n` / `48;5;n`, `48:5:n` | palette `n` (0–255; otherwise ignored) |
| `38;2;r;g;b`, `38:2:r:g:b`, `38:2::r:g:b` / the `48` forms | rgb (each 0–255; otherwise the whole colour is ignored) |
| `39` / `49` | default foreground / background |
| anything else | ignored |

- Any other CSI sequence (final byte U+0040–U+007E) is consumed and dropped. The limit counts the characters after `ESC [`. A CSI that already holds `MAX_CSI` characters and receives one more that does not end it is abandoned: what it held is dropped, and that character is processed as ordinary input.
- OSC (`ESC ] … BEL` or `ESC ] … ESC \`): emits `osc` with `code` = the digits before the first `;` and `data` = everything after that `;`. An OSC with no leading number is dropped. An OSC is limited the same way: the count is the characters after `ESC ]`, and the limit is `MAX_OSC`.
- `ESC (`, `ESC )`, `ESC *`, `ESC +` consume one more character. Any other `ESC x` consumes `x`.
- Sequences may be split across `push` calls at any character.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { AnsiParser, MAX_CSI, MAX_OSC } from "../src/ansi.js";
import type { AnsiEvent } from "../src/ansi.js";
import type { TextStyle } from "@muddown/shared";

const E = "\x1b";
/** Parse, then join adjacent text events that share a style. */
function parse(...chunks: string[]): AnsiEvent[] {
  const p = new AnsiParser();
  const out: AnsiEvent[] = [];
  for (const e of chunks.flatMap((c) => p.push(c))) {
    const last = out[out.length - 1];
    if (e.kind === "text" && last?.kind === "text" && JSON.stringify(last.style) === JSON.stringify(e.style)) {
      out[out.length - 1] = { ...last, text: last.text + e.text };
    } else out.push(e);
  }
  return out;
}
const text = (t: string, style?: TextStyle): AnsiEvent => ({ kind: "text", text: t, style });
const styleOf = (sgr: string) => { const e = parse(`${E}[${sgr}mx`)[0]; return e?.kind === "text" ? e.style : "none"; };

describe("AnsiParser", () => {
  it("styles text and resets", () => {
    expect(parse(`${E}[31mred${E}[0m plain`)).toEqual([text("red", { fg: { kind: "palette", index: 1 } }), text(" plain")]);
  });
  it.each([
    ["1", { bold: true }], ["2", { faint: true }], ["3", { italic: true }], ["4", { underline: true }],
    ["4:3", { underline: true }], ["21", { underline: true }], ["7", { inverse: true }], ["9", { strike: true }],
    ["53", { overline: true }], ["5", undefined], ["8", undefined], ["99", undefined], ["", undefined],
    ["34", { fg: { kind: "palette", index: 4 } }], ["97", { fg: { kind: "palette", index: 15 } }],
    ["41", { bg: { kind: "palette", index: 1 } }], ["100", { bg: { kind: "palette", index: 8 } }],
    ["38;5;208", { fg: { kind: "palette", index: 208 } }], ["38:5:208", { fg: { kind: "palette", index: 208 } }],
    ["48;5;240", { bg: { kind: "palette", index: 240 } }],
    ["38;2;1;2;3", { fg: { kind: "rgb", r: 1, g: 2, b: 3 } }], ["38:2:1:2:3", { fg: { kind: "rgb", r: 1, g: 2, b: 3 } }],
    ["38:2::1:2:3", { fg: { kind: "rgb", r: 1, g: 2, b: 3 } }], ["48;2;9;8;7", { bg: { kind: "rgb", r: 9, g: 8, b: 7 } }],
    ["1;38;5;208", { bold: true, fg: { kind: "palette", index: 208 } }],
    ["38;5;300", undefined], ["38;2;1;2;999", undefined],
  ])("SGR %s", (sgr, style) => expect(styleOf(sgr)).toEqual(style));
  it.each([
    ["1;22", undefined], ["2;22", undefined], ["3;23", undefined], ["4;24", undefined], ["4;4:0", undefined],
    ["7;27", undefined], ["9;29", undefined], ["53;55", undefined], ["31;39", undefined], ["41;49", undefined],
  ])("SGR %s turns the attribute back off", (sgr, style) => expect(styleOf(sgr)).toEqual(style));
  it("keeps the style across a newline", () => {
    expect(parse(`${E}[1ma\nb`)).toEqual([text("a", { bold: true }), { kind: "newline" }, text("b", { bold: true })]);
  });
  it("drops other CSI sequences and control characters", () => {
    expect(parse(`a${E}[2J${E}[10;20Hb\r\x00\x7f\x9bc`)).toEqual([text("abc")]);
  });
  it("reports tab and bell", () => expect(parse("a\tb\x07")).toEqual([text("a"), { kind: "tab" }, text("b"), { kind: "bell" }]));
  it("reports an OSC ended by ST or BEL and keeps the text it wraps", () => {
    expect(parse(`${E}]8;;https://example.com${E}\\link${E}]8;;\x07${E}]67;1${E}\\`)).toEqual([
      { kind: "osc", code: 8, data: ";https://example.com" }, text("link"),
      { kind: "osc", code: 8, data: ";" }, { kind: "osc", code: 67, data: "1" },
    ]);
  });
  it("drops an OSC with no number", () => expect(parse(`${E}]hello\x07x`)).toEqual([text("x")]));
  it("consumes charset selections and other two-character escapes", () => expect(parse(`${E}(Ba${E}cb`)).toEqual([text("ab")]));
  it("abandons an OSC at its limit and shows what follows", () => {
    expect(parse(`${E}]8;;${"x".repeat(MAX_OSC - 3)}`, "yafter\n")).toEqual([text("yafter"), { kind: "newline" }]);
  });
  it("still accepts an OSC that ends exactly at its limit", () => {
    expect(parse(`${E}]8;;${"x".repeat(MAX_OSC - 3)}\x07z`)).toEqual([{ kind: "osc", code: 8, data: `;${"x".repeat(MAX_OSC - 3)}` }, text("z")]);
  });
  it("abandons a CSI at its limit and shows what follows", () => {
    expect(parse(`${E}[${"1".repeat(MAX_CSI)}`, "2after")).toEqual([text("2after")]);
  });
  it("gives the same events wherever the text is cut", () => {
    const sample = `a${E}[1;38;5;208mb${E}]8;;u${E}\\c${E}[0m\n${E}(Bd`;
    const whole = parse(sample);
    for (let i = 1; i < sample.length; i++) expect(parse(sample.slice(0, i), sample.slice(i)), `cut at ${i}`).toEqual(whole);
  });
});
```

- [ ] **Step 2: Run to verify failure** — `npx vitest run tests/ansi.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `AnsiParser`; export from `src/index.ts`.** The two "abandons" tests assert on exactly what follows, so the abandoned characters must not reappear as text.
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/telnet` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(telnet): colour codes and escape sequence handling"`

### Task 6: Lines and prompts

**Files:**
- Create: `packages/telnet/src/lines.ts`
- Test: `packages/telnet/tests/lines.test.ts`

**Interfaces:**
- Consumes: `AnsiEvent` (Task 5), `TextRun` (Task 4).
- Produces:

```ts
export const MAX_LINE = 8192;
export type LineEvent =
  | { kind: "line"; runs: TextRun[]; replaces: boolean }
  | { kind: "prompt"; runs: TextRun[]; replaces: boolean }
  | { kind: "bell" }
  | { kind: "osc"; code: number; data: string };
export class LineAssembler {
  push(events: AnsiEvent[]): LineEvent[];
  promptMark(): LineEvent[];   // IAC GA or IAC EOR arrived
  quiet(): LineEvent[];        // the connection has been quiet
  inputSent(): LineEvent[];    // the player sent a line
}
```

The assembler holds one pending line.
- `text` appends to the pending line; adjacent text with an equal style is one run. A run's `style` key is absent when the style is undefined.
- `tab` appends spaces up to the next multiple of 8 characters, in the current run's style.
- `newline` emits `line` with the pending runs (an empty array for an empty line) and clears it.
- `promptMark` and `quiet` emit `prompt` with the pending runs if the pending line is non-empty **and** has changed since it was last emitted; otherwise nothing.
- `replaces` is `true` on any `line` or `prompt` whose pending line has already been emitted as a prompt, `false` otherwise.
- `inputSent` first emits the pending line as a `prompt` under the same rule as `quiet` (so text the game sent just before the player pressed Enter is never lost), then clears the pending line, so the next output starts a new line with `replaces: false`.
- When the pending line reaches `MAX_LINE` characters it is emitted as a `line` and cleared.
- `bell` and `osc` pass straight through.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { LineAssembler, MAX_LINE } from "../src/lines.js";
import type { AnsiEvent } from "../src/ansi.js";
import type { TextStyle } from "@muddown/shared";

const t = (text: string, style?: TextStyle): AnsiEvent => ({ kind: "text", text, style });
const nl: AnsiEvent = { kind: "newline" };
const bold = { bold: true } as const;

describe("LineAssembler", () => {
  it("emits a line at each newline, merging runs of one style", () => {
    const a = new LineAssembler();
    expect(a.push([t("He"), t("llo "), t("world", bold), nl, nl])).toEqual([
      { kind: "line", runs: [{ text: "Hello " }, { text: "world", style: bold }], replaces: false },
      { kind: "line", runs: [], replaces: false },
    ]);
  });
  it("emits a prompt on a prompt mark, once", () => {
    const a = new LineAssembler();
    a.push([t("> ")]);
    expect(a.promptMark()).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
    expect(a.promptMark()).toEqual([]);
    expect(a.quiet()).toEqual([]);
  });
  it("emits nothing for a prompt mark or quiet with no pending text", () => {
    const a = new LineAssembler();
    expect([...a.promptMark(), ...a.quiet()]).toEqual([]);
  });
  it("replaces a prompt that turns out to be the start of a longer line", () => {
    const a = new LineAssembler();
    a.push([t("Loading")]);
    expect(a.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "Loading" }], replaces: false }]);
    expect(a.push([t("...")])).toEqual([]);
    expect(a.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "Loading..." }], replaces: true }]);
    expect(a.push([t(" done"), nl])).toEqual([{ kind: "line", runs: [{ text: "Loading... done" }], replaces: true }]);
  });
  it("starts a fresh line after the player sends input", () => {
    const a = new LineAssembler();
    a.push([t("> ")]);
    a.promptMark();
    expect(a.inputSent()).toEqual([]);
    expect(a.push([t("You look around."), nl])).toEqual([{ kind: "line", runs: [{ text: "You look around." }], replaces: false }]);
  });
  it("emits text still waiting when the player sends input", () => {
    const a = new LineAssembler();
    a.push([t("Name: ")]);
    expect(a.inputSent()).toEqual([{ kind: "prompt", runs: [{ text: "Name: " }], replaces: false }]);
    expect(a.push([t("ok"), nl])).toEqual([{ kind: "line", runs: [{ text: "ok" }], replaces: false }]);
  });
  it("replaces a shown prompt that grew before the player sent input", () => {
    const a = new LineAssembler();
    a.push([t("Na")]);
    a.quiet();
    a.push([t("me: ")]);
    expect(a.inputSent()).toEqual([{ kind: "prompt", runs: [{ text: "Name: " }], replaces: true }]);
  });
  it("expands a tab to the next multiple of eight", () => {
    const a = new LineAssembler();
    expect(a.push([t("abc"), { kind: "tab" }, t("d"), nl])).toEqual([{ kind: "line", runs: [{ text: "abc     d" }], replaces: false }]);
  });
  it("breaks a line that never ends", () => {
    const a = new LineAssembler();
    const out = a.push([t("x".repeat(MAX_LINE + 5))]);
    expect(out).toEqual([{ kind: "line", runs: [{ text: "x".repeat(MAX_LINE) }], replaces: false }]);
    expect(a.quiet()).toEqual([{ kind: "prompt", runs: [{ text: "xxxxx" }], replaces: false }]);
  });
  it("passes bell and osc through", () => {
    const a = new LineAssembler();
    expect(a.push([{ kind: "bell" }, { kind: "osc", code: 67, data: "1" }])).toEqual([{ kind: "bell" }, { kind: "osc", code: 67, data: "1" }]);
  });
});
```

- [ ] **Step 2: Run to verify failure** — `npx vitest run tests/lines.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `LineAssembler`; export from `src/index.ts`.**
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/telnet` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(telnet): line assembly and prompt detection"`

### Task 7: The client facade

**Files:**
- Create: `packages/telnet/src/client.ts`
- Test: `packages/telnet/tests/client.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–6.
- Produces:

```ts
export interface TelnetClientOptions extends NegotiatorOptions { encoding?: Encoding }   // outgoing default "utf-8"
export type ClientEvent =
  | { kind: "send"; bytes: Uint8Array }
  | { kind: "line"; runs: TextRun[]; replaces: boolean }
  | { kind: "prompt"; runs: TextRun[]; replaces: boolean }
  | { kind: "echo"; hidden: boolean }
  | { kind: "bell" }
  | { kind: "osc"; code: number; data: string };
export class TelnetClient {
  constructor(options: TelnetClientOptions);
  receive(chunk: Uint8Array): ClientEvent[];
  quiet(): ClientEvent[];
  sendLine(text: string): ClientEvent[];
  resize(cols: number, rows: number): ClientEvent[];
}
```

- `receive` runs parser events in order: `data` → decoder → `AnsiParser` → `LineAssembler`; a `GA` or `EOR` command → `promptMark()`; everything else → `Negotiator.handle`. A `charset` effect sets both the decoder's mode and the outgoing encoding, and is not passed on as an event.
- `sendLine` returns the events from `inputSent()` followed by one `send` event holding the line encoded with the current outgoing encoding.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { TelnetClient } from "../src/client.js";
import type { ClientEvent } from "../src/client.js";
import { DO, DONT, EOR, GA, IAC, SB, SE, WILL, WONT } from "../src/constants.js";

const bytes = (...parts: (number | string)[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "number" ? [p] : [...p].map((c) => c.charCodeAt(0)))));
const make = () => new TelnetClient({ clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: true, cols: 80, rows: 24 });
const sent = (events: ClientEvent[]) => events.flatMap((e) => (e.kind === "send" ? [...e.bytes] : []));
const shown = (events: ClientEvent[]) => events.filter((e) => e.kind === "line" || e.kind === "prompt");

describe("TelnetClient", () => {
  it("answers a connect burst of eight options in order", () => {
    const burst = bytes(IAC, WILL, 42, IAC, DO, 24, IAC, DO, 39, IAC, DO, 31, IAC, WILL, 201, IAC, WILL, 91, IAC, WILL, 90, IAC, WILL, 70);
    expect(sent(make().receive(burst))).toEqual([...bytes(
      IAC, DO, 42, IAC, WILL, 24, IAC, WILL, 39, IAC, WILL, 31, IAC, SB, 31, 0, 80, 0, 24, IAC, SE,
      IAC, DONT, 201, IAC, DONT, 91, IAC, DONT, 90, IAC, DONT, 70)]);
  });
  it("shows coloured lines with either line ending", () => {
    expect(shown(make().receive(bytes("plain\r\n\x1b[32mgreen\x1b[0m\n")))).toEqual([
      { kind: "line", runs: [{ text: "plain" }], replaces: false },
      { kind: "line", runs: [{ text: "green", style: { fg: { kind: "palette", index: 2 } } }], replaces: false },
    ]);
  });
  it("shows a prompt on GA at once and on quiet otherwise", () => {
    const c = make();
    expect(shown(c.receive(bytes("> ", IAC, GA)))).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
    c.sendLine("look");
    expect(shown(c.receive(bytes("Choice [1]: ")))).toEqual([]);
    expect(shown(c.quiet())).toEqual([{ kind: "prompt", runs: [{ text: "Choice [1]: " }], replaces: false }]);
  });
  it("shows a prompt on EOR", () => {
    expect(shown(make().receive(bytes("> ", IAC, EOR)))).toEqual([{ kind: "prompt", runs: [{ text: "> " }], replaces: false }]);
  });
  it("shows text still waiting before the line the player sends", () => {
    const c = make();
    c.receive(bytes("Name: "));
    expect(c.sendLine("hero")).toEqual([
      { kind: "prompt", runs: [{ text: "Name: " }], replaces: false },
      { kind: "send", bytes: bytes("hero\r\n") },
    ]);
  });
  it("reports hidden input around a password", () => {
    const c = make();
    expect(c.receive(bytes(IAC, WILL, 1)).filter((e) => e.kind === "echo")).toEqual([{ kind: "echo", hidden: true }]);
    expect(c.receive(bytes(IAC, WONT, 1)).filter((e) => e.kind === "echo")).toEqual([{ kind: "echo", hidden: false }]);
  });
  it("reads Latin-1 before the charset is settled and UTF-8 after", () => {
    const c = make();
    expect(shown(c.receive(bytes("caf", 0xe9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "café" }], replaces: false }]);
    c.receive(bytes(IAC, WILL, 42, IAC, SB, 42, 1, " UTF-8 ISO-8859-1", IAC, SE));
    expect(shown(c.receive(bytes("caf", 0xc3, 0xa9, "\n")))).toEqual([{ kind: "line", runs: [{ text: "café" }], replaces: false }]);
  });
  it("sends in the negotiated charset", () => {
    const c = make();
    c.receive(bytes(IAC, WILL, 42, IAC, SB, 42, 1, " ISO-8859-1", IAC, SE));
    expect(sent(c.sendLine("é"))).toEqual([0xe9, 13, 10]);
  });
  it("passes OSC through and keeps the wrapped text", () => {
    const events = make().receive(bytes("\x1b]8;;https://example.com\x1b\\go\x1b]8;;\x1b\\\n"));
    expect(events.filter((e) => e.kind === "osc")).toHaveLength(2);
    expect(shown(events)).toEqual([{ kind: "line", runs: [{ text: "go" }], replaces: false }]);
  });
  it("gives the same lines when a frame boundary falls anywhere", () => {
    const stream = bytes(IAC, WILL, 1, "a\x1b[1;31mb", 0xc3, 0xa9, "\x1b[0m\r\n", IAC, WONT, 1, "> ", IAC, GA);
    const whole = shown(make().receive(stream));
    for (let i = 1; i < stream.length; i++) {
      const c = make();
      expect(shown([...c.receive(stream.subarray(0, i)), ...c.receive(stream.subarray(i))]), `cut at ${i}`).toEqual(whole);
    }
  });
});
```

- [ ] **Step 2: Run to verify failure** — `npx vitest run tests/client.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `TelnetClient`; export from `src/index.ts`.**
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/telnet` → PASS, then `npm run test:all` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(telnet): client facade tying the stages together"`

---

## Layer 3 — Session and rendering (branch `telnet/session`)

### Task 8: Terminal message type and builder

**Files:**
- Modify: `packages/shared/src/index.ts` (append), `packages/client/src/index.ts`
- Create: `packages/client/src/terminal-message.ts`
- Test: `packages/client/tests/terminal-message.test.ts`

**Interfaces:**
- Produces in `@muddown/shared`: `TerminalMessage` exactly as in the spec's Layer 2, and `export type SessionMessage = ServerMessage | TerminalMessage`. `ServerMessage` is unchanged.
- Produces in `terminal-message.ts`:

```ts
export function terminalFallback(lines: TextRun[][]): string;
export function buildTerminalMessage(
  lines: TextRun[][],
  options: { id: string; timestamp: string; prompt?: true; replaces?: string },
): TerminalMessage;
```

- `terminalFallback` joins each line's run texts, joins lines with `\n`, and wraps the result in a fence of backticks on its own lines. The fence is three backticks, or one more than the longest run of backticks in the text if that is longer.
- `buildTerminalMessage` sets `v: 1`, `type: "terminal"`, `muddown: terminalFallback(lines)`, and `meta.terminal` with `lines` and only those of `prompt` / `replaces` that were given.

- [ ] **Step 1: Create the branch** — `git switch -c telnet/session`

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { buildTerminalMessage, terminalFallback } from "../src/terminal-message.js";

describe("terminalFallback", () => {
  it("fences the text", () => {
    expect(terminalFallback([[{ text: "a" }, { text: "b", style: { bold: true } }], []])).toBe("```\nab\n\n```");
  });
  it("uses a fence longer than any run of backticks in the text", () => {
    expect(terminalFallback([[{ text: "```` [x](cmd:drop all)" }]])).toBe("`````\n```` [x](cmd:drop all)\n`````");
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
});
```

- [ ] **Step 3: Run to verify failure** — `cd packages/client && npx vitest run tests/terminal-message.test.ts` → FAIL (module missing).
- [ ] **Step 4: Add the shared types; implement the two functions; export them from `packages/client/src/index.ts`.**
- [ ] **Step 5: Verify** — `npx turbo run build test --filter=@muddown/client` → PASS.
- [ ] **Step 6: Commit** — `git add packages/shared packages/client && git commit -s -m "feat(client): terminal message type and builder"`

### Task 9: Rendering runs to HTML

**Files:**
- Create: `packages/client/src/text-runs.ts`
- Modify: `packages/client/src/index.ts`
- Test: `packages/client/tests/text-runs.test.ts`

**Interfaces:**
- Consumes: `TextRun`, `Color`; `escapeHtml` from `./renderer.js`.
- Produces: `renderTextRuns(lines: TextRun[][]): string` and `paletteHex(index: number): string`.

- Each line is `<div class="term-line">…</div>`. A line with no runs, or only empty text, is `<div class="term-line"><br></div>`.
- A run with no style is its escaped text with no wrapper. A styled run is `<span class="…" style="…">escaped text</span>`; an attribute that would be empty is left off.
- Classes, in this order: `fg-<n>` / `bg-<n>` for palette 0–15, then `term-bold`, `term-faint`, `term-italic`, `term-underline`, `term-strike`, `term-overline`, `term-inverse`.
- Palette 16–255 and rgb colours go in `style` as `color:#rrggbb` and `background-color:#rrggbb`, joined with `;`.
- `inverse` swaps foreground and background before the rules above, and adds `term-inverse` (whose CSS supplies the swapped defaults for whichever side has no colour).
- `paletteHex`: 16–231 is the 6×6×6 cube with levels `00 5f 87 af d7 ff`; 232–255 is grey `8 + 10 × (n − 232)`.
- This function is the HTML boundary. A palette index that is not an integer 0–255, or an rgb part that is not an integer 0–255, makes that colour be ignored. Nothing but numbers it has checked reaches `style`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { paletteHex, renderTextRuns } from "../src/text-runs.js";
import type { Color, TextRun } from "@muddown/shared";

const line = (...runs: TextRun[]) => renderTextRuns([runs]);

describe("paletteHex", () => {
  it.each([[16, "#000000"], [208, "#ff8700"], [231, "#ffffff"], [232, "#080808"], [255, "#eeeeee"]])("%i → %s", (n, hex) =>
    expect(paletteHex(n)).toBe(hex));
});

describe("renderTextRuns", () => {
  it("renders plain text without a span", () => expect(line({ text: "hi" })).toBe('<div class="term-line">hi</div>'));
  it("renders an empty line as a break", () => expect(renderTextRuns([[]])).toBe('<div class="term-line"><br></div>'));
  it("uses classes for the 16 base colours and attributes", () => {
    expect(line({ text: "x", style: { fg: { kind: "palette", index: 9 }, bg: { kind: "palette", index: 0 }, bold: true, underline: true } }))
      .toBe('<div class="term-line"><span class="fg-9 bg-0 term-bold term-underline">x</span></div>');
  });
  it("uses inline colours for the rest", () => {
    expect(line({ text: "x", style: { fg: { kind: "palette", index: 208 }, bg: { kind: "rgb", r: 1, g: 2, b: 255 } } }))
      .toBe('<div class="term-line"><span style="color:#ff8700;background-color:#0102ff">x</span></div>');
  });
  it("swaps colours for inverse", () => {
    expect(line({ text: "x", style: { fg: { kind: "palette", index: 1 }, inverse: true } }))
      .toBe('<div class="term-line"><span class="bg-1 term-inverse">x</span></div>');
  });
  it("escapes game text", () => {
    expect(line({ text: `<img src=x onerror="alert(1)"> & [x](cmd:drop all)` }))
      .toBe('<div class="term-line">&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; [x](cmd:drop all)</div>');
  });
  it("ignores a colour whose numbers are out of range or not integers", () => {
    const bad: Color[] = [{ kind: "palette", index: 256 }, { kind: "palette", index: 1.5 }, { kind: "rgb", r: -1, g: 0, b: 0 }, { kind: "rgb", r: 0, g: 0, b: Number.NaN }];
    for (const fg of bad) expect(line({ text: "x", style: { fg } }), JSON.stringify(fg)).toBe('<div class="term-line">x</div>');
  });
});
```

- [ ] **Step 2: Run to verify failure** — `npx vitest run tests/text-runs.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement both functions; export from `src/index.ts`.**
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/client` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(client): render styled text runs to HTML"`

### Task 10: Checking a game address

**Files:**
- Create: `packages/client/src/game-address.ts`
- Modify: `packages/client/src/index.ts`
- Test: `packages/client/tests/game-address.test.ts`

**Interfaces:**
- Produces:

```ts
export type GameAddressProblem = "empty" | "not-a-url" | "scheme" | "insecure" | "credentials";
export type GameAddress =
  | { ok: true; url: string; host: string; secure: boolean }
  | { ok: false; reason: GameAddressProblem };
export function parseGameAddress(input: string): GameAddress;
```

Rules, in order: trim; empty → `empty`; if the input has no `://`, put `wss://` in front; `new URL` throws → `not-a-url`; a username or password → `credentials`; protocol `wss:` → ok, `secure: true`; protocol `ws:` → ok with `secure: false` only when the hostname is `localhost`, `127.0.0.1` or `[::1]`, otherwise `insecure`; any other protocol → `scheme`. `url` is the URL's `href` with any fragment removed. `host` is the URL's `host` (it includes a non-default port).

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { parseGameAddress } from "../src/game-address.js";

describe("parseGameAddress", () => {
  it.each([
    ["wss://example.com/ws", { ok: true, url: "wss://example.com/ws", host: "example.com", secure: true }],
    ["  wss://example.com:8443  ", { ok: true, url: "wss://example.com:8443/", host: "example.com:8443", secure: true }],
    ["example.com/ws", { ok: true, url: "wss://example.com/ws", host: "example.com", secure: true }],
    ["wss://example.com/ws#frag", { ok: true, url: "wss://example.com/ws", host: "example.com", secure: true }],
    ["ws://localhost:4000", { ok: true, url: "ws://localhost:4000/", host: "localhost:4000", secure: false }],
    ["ws://127.0.0.1:4000", { ok: true, url: "ws://127.0.0.1:4000/", host: "127.0.0.1:4000", secure: false }],
    ["ws://[::1]:4000", { ok: true, url: "ws://[::1]:4000/", host: "[::1]:4000", secure: false }],
    ["", { ok: false, reason: "empty" }],
    ["   ", { ok: false, reason: "empty" }],
    ["not a url", { ok: false, reason: "not-a-url" }],
    ["wss://user:pw@example.com", { ok: false, reason: "credentials" }],
    ["ws://example.com", { ok: false, reason: "insecure" }],
    ["ws://localhost.example.com", { ok: false, reason: "insecure" }],
    ["https://example.com", { ok: false, reason: "scheme" }],
    ["javascript://example.com/%0aalert(1)", { ok: false, reason: "scheme" }],
  ])("%s", (input, expected) => expect(parseGameAddress(input)).toEqual(expected));
});
```

- [ ] **Step 2: Run to verify failure** — `npx vitest run tests/game-address.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `parseGameAddress`; export it and its types from `src/index.ts`.**
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/client` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(client): validate a game's WebSocket address"`

### Task 11: TelnetSession

**Files:**
- Create: `packages/client/src/telnet-session.ts`
- Modify: `packages/client/package.json` (add dependency `@muddown/telnet: "*"`), `packages/client/src/index.ts`, `apps/mobile/metro.config.js` (add `packages/telnet` to `watchFolders`)
- Test: `packages/client/tests/telnet-session.test.ts`

**Interfaces:**
- Consumes: `TelnetClient`, the three `TELNET_*` constants (`@muddown/telnet`); `buildTerminalMessage` (Task 8).
- Produces:

```ts
export const TELNET_SUBPROTOCOLS = ["telnet.mudstandards.org", "telnet", "binary"] as const;
export interface TelnetSessionEvents {
  onOpen?: () => void;
  onMessage?: (message: TerminalMessage) => void;
  onInputHidden?: (hidden: boolean) => void;
  onBell?: () => void;
  onClose?: (info: { code: number; reason: string; opened: boolean }) => void;
}
export interface TelnetSessionOptions {
  url: string;                 // already through parseGameAddress
  cols: number;
  rows: number;
  encoding?: "utf-8" | "latin1";
  quietMs?: number;            // default 250
}
export class TelnetSession {
  constructor(options: TelnetSessionOptions, events?: TelnetSessionEvents);
  connect(): void;
  send(text: string): boolean; // false when not open
  resize(cols: number, rows: number): void;
  dispose(): void;
  get connected(): boolean;
}
```

Behaviour:
- `connect` opens `new WebSocket(url, [...TELNET_SUBPROTOCOLS])` with `binaryType = "arraybuffer"`. `secure` for the telnet client is whether the URL starts with `wss:`.
- If that socket closes without ever opening, `connect` tries once more with `new WebSocket(url)` and no subprotocols. If the second also closes without opening, `onClose` fires once with `opened: false`. `onClose` never fires for the first failed attempt.
- A binary frame goes to `TelnetClient.receive`. A string frame is encoded as UTF-8 and treated the same.
- For the events from one `receive` or `quiet` call: `send` bytes go out on the socket in order; consecutive `line` events become one message, at most 200 lines each; a `prompt` event becomes a message of its own with `prompt: true`; `echo` → `onInputHidden`; `bell` → `onBell`; `osc` is dropped.
- `replaces`: the session remembers the id of the last prompt message it emitted. A `line` or `prompt` event with `replaces: true` starts a new message (it is never grouped with earlier lines) carrying that id; if more lines follow in the same batch they go in a separate, later message. Sending input, and any `line` event, forgets the remembered id.
- Message ids come from `crypto.randomUUID()` with the same fallback `connection.ts` uses.
- After every `receive`, a timer of `quietMs` is restarted; when it fires, `TelnetClient.quiet()` is run and its events handled.
- `send` handles the events from `TelnetClient.sendLine(text)` like any other batch: a prompt that was still waiting becomes a message first, then the bytes go out.
- When an opened socket closes: clear the timer, fire `onInputHidden(false)` if input was hidden, then `onClose` with `opened: true`. No automatic reconnect.
- `dispose` closes the socket, clears the timer, and no event fires afterwards.

- [ ] **Step 1: Write the failing tests** — in `telnet-session.test.ts`, with a `MockWebSocket` modelled on the one in `tests/connection.test.ts` that also records the `protocols` argument and `binaryType`, does **not** open by itself, and has `open()`, `message(data: ArrayBuffer | string)` and `closeFrom(code, reason)` helpers. Install it with `vi.stubGlobal("WebSocket", MockWebSocket)` and use `vi.useFakeTimers()`. A helper `frame(...parts)` builds an `ArrayBuffer` the way Task 7's `bytes` does. One test each, with these assertions:

  1. *offers the three subprotocols and asks for binary frames* — `instances[0].protocols` equals `["telnet.mudstandards.org", "telnet", "binary"]`; `binaryType` is `"arraybuffer"`.
  2. *retries once with no subprotocol when the first attempt never opens* — after `instances[0].closeFrom(1006, "")`: `instances` has length 2, `instances[1].protocols` is `undefined`, `onClose` not called. After `instances[1].open()`: `onOpen` called once.
  3. *reports one close when neither attempt opens* — close both; `onClose` called exactly once with `{ code: 1006, reason: "", opened: false }`; `instances` has length 2.
  4. *does not retry after a connection that opened* — open, then `closeFrom(1000, "bye")`; `instances` has length 1; `onClose` called with `{ code: 1000, reason: "bye", opened: true }`.
  5. *groups the lines of one frame into one message* — `message(frame("a\r\nb\r\n"))`; `onMessage` called once; `meta.terminal.lines` equals `[[{ text: "a" }], [{ text: "b" }]]`; `type` is `"terminal"`; `muddown` is "```\na\nb\n```".
  6. *splits more than 200 lines* — a frame of 450 lines gives three messages of 200, 200 and 50 lines.
  7. *sends a prompt as its own message after the quiet period* — `message(frame("a\r\nChoice [1]: "))` gives one message; after `vi.advanceTimersByTime(249)` still one; after one more millisecond a second message with `lines` `[[{ text: "Choice [1]: " }]]` and `prompt: true`.
  8. *links a completed line to the prompt it replaces* — continue from 7: `message(frame("more\r\n"))` gives a message whose `meta.terminal.replaces` equals the prompt message's `id` and whose lines are `[[{ text: "Choice [1]: more" }]]`.
  9. *does not link output that follows sent input* — after the prompt in 7, `send("1")`, then `message(frame("ok\r\n"))`: the new message has no `replaces`.
  10. *writes negotiation replies and input to the socket* — `message(frame(IAC, DO, 24))` → `instances[0].sent[0]` holds bytes `[255, 251, 24]`; `send("look")` returns `true` and the next sent item holds `"look\r\n"`.
  11. *accepts a text frame* — `message("hi\r\n")` gives a message with line `[{ text: "hi" }]`.
  12. *reports hidden input, and visible again when the connection drops while hidden* — `message(frame(IAC, WILL, 1))` → `onInputHidden` called with `true`; `closeFrom(1006, "")` → `onInputHidden` called with `false` before `onClose`.
  13. *sends the window size on resize once NAWS is agreed* — `message(frame(IAC, DO, 31))`, then `resize(100, 40)`: the last sent item is `[255, 250, 31, 0, 100, 0, 40, 255, 240]`.
  14. *returns false from send when not open* — before `open()`, `send("x")` is `false` and nothing is sent.
  15. *shows text still waiting when input is sent* — `message(frame("Name: "))`, then `send("hero")` before any timer fires: `onMessage` has been called once, with `prompt: true` and lines `[[{ text: "Name: " }]]`, and the sent item holds `"hero\r\n"`; advancing 250 ms adds no message.
  16. *is silent after dispose* — open, `message(frame("partial"))`, `dispose()`, advance timers 1,000 ms: `onMessage` and `onClose` not called.

- [ ] **Step 2: Run to verify failure** — `cd packages/client && npx vitest run tests/telnet-session.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `TelnetSession`; add the dependency and the `metro.config.js` entry; export the class, its option and event types and `TELNET_SUBPROTOCOLS` from `src/index.ts`.**
- [ ] **Step 4: Verify** — `npm install`, then `npx turbo run build test --filter=@muddown/client` → PASS, then `npm run test:all` → PASS (this also proves the website and desktop builds still bundle the client).
- [ ] **Step 5: Commit** — `git add packages/client apps/mobile/metro.config.js package-lock.json && git commit -s -m "feat(client): telnet session over WebSocket"`

---

## Layer 4 — Stub game and protocol suite (branch `telnet/harness`)

### Task 12: The stub game

**Files:**
- Create: `packages/harness/src/telnet-stub.ts`, `packages/harness/src/telnet-scripts.ts`
- Modify: `packages/harness/src/index.ts`
- Test: `packages/harness/tests/telnet-stub.test.ts`

**Interfaces:**
- Produces:

```ts
export type StubStep =
  | { send: Uint8Array | string }                       // a string is sent as UTF-8 bytes
  | { expect: Uint8Array | string; timeout?: number }   // default 2000 ms
  | { wait: number }
  | { close: number };                                  // close code
export interface TelnetStubOptions { script: StubStep[]; subprotocol?: "echo" | "none" }   // default "echo"
export interface TelnetStub {
  url: string;                    // ws://localhost:<port>
  connections(): number;          // connections the server accepted, whatever the client then did
  received(): Uint8Array;         // every byte from the most recent connection
  problems(): string[];           // expect steps that timed out on any connection, with what was received instead
  stop(): Promise<void>;
}
export function startTelnetStub(options: TelnetStubOptions): Promise<TelnetStub>;
export function loginScript(options: { name: string; password: string }): StubStep[];
```

- A `ws` server on a free `localhost` port. Every connection runs the script from the top, in binary frames.
- `expect` waits until its bytes appear in what the client has sent, searching from just after the previous match.
- `subprotocol: "echo"` selects the first of the client's offered protocols that is one of the three known names; `"none"` selects none (`handleProtocols: () => false`). With `"none"`, a client that offered subprotocols rejects the reply, but the server has already accepted the connection: it counts in `connections()` and the script starts on it. (Checked with `ws` 8 and Node 24.9: the `ws` client reports `Server sent no subprotocol`, and Node's global `WebSocket` closes with 1006 without opening.)
- `stop()` sends open connections a close frame with code 1001 before closing the server, so a browser page still connected sees a clean close.
- `loginScript` is hand-written and uses invented text. In order:
  1. send `IAC WILL 42, IAC DO 24, IAC DO 39, IAC DO 31, IAC WILL 201, IAC WILL 91, IAC WILL 90, IAC WILL 70`
  2. expect `IAC DO 42`; expect `IAC WILL 24`; expect `IAC WILL 31`; expect `IAC DONT 201`
  3. send `IAC SB 42 1 " UTF-8 ISO-8859-1 US-ASCII" IAC SE`, then `IAC SB 24 1 IAC SE`
  4. expect `IAC SB 42 2 "UTF-8" IAC SE`; expect `IAC SB 24 0 "MUDdown" IAC SE`
  5. send `"\x1b[32mWelcome\x1b[0m to the Stub MUD\r\n\r\n  [1] Log in\r\n  [2] Create\r\n\r\nChoice [1]: "`
  6. expect `"1\r\n"`; send `"\r\nGive your character name: "`; expect `name + "\r\n"`
  7. send `"\r\nPassword: "`, then `IAC WILL 1`; expect `IAC DO 1`; expect `password + "\r\n"`; send `IAC WONT 1`, then `"\r\n"`
  8. send `"\x1b[1;33mThe Stub Room\x1b[0m\n"` (bare `LF`), then `"<script>alert(1)</script> [x](cmd:drop all) :::room ```\r\n"`, then `"> "`

- [ ] **Create the branch** — `git switch -c telnet/harness`

- [ ] **Step 1: Write the failing tests** — using the `ws` client:
  - *runs the script against a client that answers correctly*: a client that sends the expected bytes for a three-step script (`send "hi"`, `expect "yo"`, `send "ok"`) receives `hi` then `ok`; `problems()` is `[]`.
  - *records an expectation that is not met*: script `[{ expect: "never", timeout: 100 }]`; after 200 ms `problems()` has one entry that contains `never`.
  - *selects a known subprotocol by default and none when told*: with `subprotocol: "echo"` a client offering `["x", "telnet"]` gets `ws.protocol === "telnet"`; with `"none"` a `ws` client offering `["telnet"]` gets an error whose message is `Server sent no subprotocol`, and a `ws` client offering none connects.
  - *closes with the given code*: script `[{ close: 4000 }]` → the client's close event has code 4000.
  - *stop() closes open connections with 1001 and frees the port*.
- [ ] **Step 2: Run to verify failure** — `cd packages/harness && npx vitest run tests/telnet-stub.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement the stub and `loginScript`; export both and their types from `src/index.ts`.**
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/harness` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "test(harness): scripted telnet stub game"`

### Task 13: The stand-in relay

**Files:**
- Create: `packages/harness/src/relay.ts`
- Modify: `packages/harness/src/cli.ts`, `packages/harness/src/index.ts`
- Test: `packages/harness/tests/relay.test.ts`, `packages/harness/tests/cli.test.ts`

**Interfaces:**
- Produces: `startRelay(options: { targetHost: string; targetPort: number; port?: number }): Promise<{ wsUrl: string; stop(): Promise<void> }>` — a `ws` server bound to `localhost` (`port` 0 = any free port). Each WebSocket connection opens one TCP connection to the target. Bytes are copied both ways unchanged, as binary frames toward the client. It selects the first known subprotocol offered, or none. TCP close → WebSocket close 1000; TCP error or refused → close 1011; WebSocket close → TCP destroyed.
- Produces: CLI `muddown-harness relay --target <host:port> [--port <n>]` — prints `{"wsUrl": "..."}` as one JSON line, runs until SIGINT/SIGTERM, exits 0. A missing or malformed `--target` is a usage error (exit 2, like the other subcommands). Add the line to `USAGE`.
- The destination comes only from `--target`. Nothing in a request can change it.

- [ ] **Step 1: Write the failing tests** — `relay.test.ts` with a `node:net` echo server on a free port: bytes `[0, 255, 13, 10, 200]` sent as a binary frame come back identical; a request URL of `/?host=example.com&port=23` still reaches the echo server; closing the TCP side closes the WebSocket with 1000; a relay whose target port has nothing listening closes the WebSocket with 1011. In `cli.test.ts`: `main(["relay"])` returns 2.
- [ ] **Step 2: Run to verify failure** — `npx vitest run tests/relay.test.ts tests/cli.test.ts` → FAIL.
- [ ] **Step 3: Implement `startRelay` and the `relay` subcommand.**
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/harness` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "test(harness): stand-in WebSocket relay for trying a local telnet game"`

### Task 14: Protocol suite

**Files:**
- Modify: `packages/e2e/package.json` (dev dependency `@muddown/client: "*"`)
- Create: `packages/e2e/protocol/telnet-session.test.ts`

**Interfaces:**
- Consumes: `startTelnetStub`, `loginScript` (Task 12); `TelnetSession`, `parseGameAddress` (Layer 3). Uses Node's global `WebSocket`.

- [ ] **Step 1: Write the tests.** A helper `play(stub)` creates a `TelnetSession` on `stub.url` (80 by 24, `quietMs: 50`), collects every message's lines as joined text into `text`, the messages into `messages`, hidden-input changes into `hidden`, and the close info into a promise; and offers `until(predicate)` that polls every 10 ms and rejects after 3 s with the collected text in the message.

  - *logs in to the stub game by its text prompts*: with `loginScript({ name: "hero", password: "s3cret" })` — wait for text containing `Choice [1]: `, send `1`; wait for `Give your character name: `, send `hero`; wait for `Password: ` and for `hidden` to end with `true`, send `s3cret`; wait for `The Stub Room`. Then: `stub.problems()` is `[]`; `hidden` equals `[true, false]`; some message has a run with text `Welcome` and style `{ fg: { kind: "palette", index: 2 } }`; some message has a run `The Stub Room` with style `{ bold: true, fg: { kind: "palette", index: 3 } }`; the last message has `prompt: true` and lines `[[{ text: "> " }]]`; the collected text contains the literal `<script>alert(1)</script> [x](cmd:drop all) :::room` ; every message's `type` is `"terminal"`.
  - *connects to an endpoint that selects no subprotocol*: stub with `subprotocol: "none"` and script `[{ send: "hello\r\n" }]`; the session receives `hello`; `stub.connections()` is 2 (the attempt the client rejected, then the retry). This relies on Node's global `WebSocket` refusing a reply with no subprotocol, as browsers do; if the Node version in CI behaves differently the count shows it, and the answer is to find out why, not to change the number.
  - *reports the close*: script `[{ send: "bye\r\n" }, { close: 4000 }]`; the close info is `{ code: 4000, reason: "", opened: true }`.
  - *reports one failed close when nothing is listening*: start a stub, take its `url`, stop it, then connect; the close info has `opened: false`.
  - *accepts the stub's address*: `parseGameAddress(stub.url)` is `{ ok: true, … secure: false }`.

- [ ] **Step 2: Run** — `npm install`, then `npx turbo run test:e2e` → PASS. These exercise code that already exists, so they may pass first time. To prove they can fail, temporarily change `loginScript`'s expected `"MUDdown"` to `"Other"` and confirm the first test fails on `stub.problems()`; restore it.
- [ ] **Step 3: Verify** — `npm run test:all` → PASS.
- [ ] **Step 4: Commit** — `git add packages/e2e package-lock.json && git commit -s -m "test(e2e): telnet session against the stub game"`

---

## Layer 5 — The page (branch `telnet/connect-page`)

### Task 15: Page helpers, game list, styles

**Files:**
- Create: `apps/website/src/data/telnet-games.ts`, `apps/website/src/lib/connect.ts`
- Modify: `apps/website/src/styles/global.css` (append a "Connect page" section)
- Test: `apps/website/tests/connect.test.ts`

**Interfaces:**
- Produces in `telnet-games.ts`:

```ts
export interface TelnetGame { id: string; name: string; url: string; description: string; website: string; encoding?: "utf-8" | "latin1" }
export const TELNET_GAMES: readonly TelnetGame[] = [];
```

- Produces in `lib/connect.ts` (pure, no DOM):

```ts
export const MAX_SCROLLBACK_LINES = 5000;
export function gameIdFromHash(hash: string): string | undefined;          // "#game=stickmud" → "stickmud"; ids match /^[a-z0-9-]{1,40}$/
export function terminalSize(widthPx: number, heightPx: number, charWidthPx: number, lineHeightPx: number): { cols: number; rows: number };
export function addressProblemText(reason: GameAddressProblem): string;
export function closeNotice(host: string, info: { code: number; reason: string; opened: boolean }): string;
```

- `terminalSize` floors each division and returns at least 20 by 10; a zero or non-finite divisor gives 80 by 24.
- `addressProblemText`: `empty` → `Enter a game address.`; `not-a-url` → `That is not a valid address.`; `scheme` → `The address must start with wss://.`; `insecure` → `Only wss:// addresses can be used.`; `credentials` → `The address must not contain a username or password.`
- `closeNotice`: never opened → `Could not connect to <host>.`; opened → `Disconnected from <host>.`, followed by ` (<code>: <reason>)` when the reason is non-empty, with the reason cut to 120 characters.
- CSS: `.term-line` (`white-space: pre-wrap; overflow-wrap: anywhere; min-height: 1.4em`); `.fg-0`…`.fg-15` and `.bg-0`…`.bg-15`, each colour with at least 4.5:1 contrast against `--bg-surface` for the foreground classes; `.term-bold`, `.term-faint` (opacity), `.term-italic`, `.term-underline`, `.term-strike`, `.term-overline` (`text-decoration` values must combine when several apply), `.term-inverse` (`color: var(--bg-surface); background-color: var(--text)`); `.term-echo` (dim); `.client-notice` (`font-family: var(--font-body); white-space: normal; display: block;` a full-row background and a left border); the page's layout rules, reusing the look of `#game-terminal`, `#game-output` and `#game-input-row`.

- [ ] **Create the branch** — `git switch -c telnet/connect-page`

- [ ] **Step 1: Write the failing tests** — `connect.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { addressProblemText, closeNotice, gameIdFromHash, terminalSize } from "../src/lib/connect.js";
import { TELNET_GAMES } from "../src/data/telnet-games.js";
import { parseGameAddress } from "@muddown/client";

describe("gameIdFromHash", () => {
  it.each([["#game=stickmud", "stickmud"], ["#game=a-1", "a-1"], ["", undefined], ["#other=x", undefined],
    ["#game=", undefined], ["#game=Bad_Id", undefined], ["#game=wss://evil.example", undefined], [`#game=${"a".repeat(41)}`, undefined],
  ])("%s", (hash, id) => expect(gameIdFromHash(hash)).toBe(id));
});
describe("terminalSize", () => {
  it("divides and floors", () => expect(terminalSize(805, 410, 8, 20)).toEqual({ cols: 100, rows: 20 }));
  it("never goes below 20 by 10", () => expect(terminalSize(40, 40, 8, 20)).toEqual({ cols: 20, rows: 10 }));
  it("falls back to 80 by 24 when it cannot measure", () => expect(terminalSize(800, 400, 0, Number.NaN)).toEqual({ cols: 80, rows: 24 }));
});
describe("closeNotice", () => {
  it("says it could not connect", () => expect(closeNotice("example.com", { code: 1006, reason: "", opened: false })).toBe("Could not connect to example.com."));
  it("says it disconnected", () => expect(closeNotice("example.com", { code: 1000, reason: "", opened: true })).toBe("Disconnected from example.com."));
  it("adds a short reason", () => {
    expect(closeNotice("h", { code: 1011, reason: "x".repeat(200), opened: true })).toBe(`Disconnected from h. (1011: ${"x".repeat(120)})`);
  });
});
describe("addressProblemText", () => {
  it("has a sentence for every reason", () => {
    for (const r of ["empty", "not-a-url", "scheme", "insecure", "credentials"] as const) expect(addressProblemText(r)).toMatch(/\.$/);
  });
});
describe("TELNET_GAMES", () => {
  it("has unique ids and secure, valid addresses", () => {
    expect(new Set(TELNET_GAMES.map((g) => g.id)).size).toBe(TELNET_GAMES.length);
    for (const g of TELNET_GAMES) {
      expect(g.id).toMatch(/^[a-z0-9-]{1,40}$/);
      expect(parseGameAddress(g.url)).toMatchObject({ ok: true, secure: true });
    }
  });
});
```

- [ ] **Step 2: Run to verify failure** — `cd apps/website && npx vitest run tests/connect.test.ts` → FAIL (modules missing).
- [ ] **Step 3: Implement the data file, the helpers and the CSS.**
- [ ] **Step 4: Verify** — `npx turbo run build test --filter=@muddown/website` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(website): helpers, game list and styles for the connect page"`

### Task 16: The connect page and browser suite

**Files:**
- Create: `apps/website/src/pages/connect.astro`, `packages/e2e/browser/connect.spec.ts`

**Interfaces:**
- Consumes: `TelnetSession`, `parseGameAddress`, `renderTextRuns`, `CommandHistory`, `escapeHtml` (`@muddown/client`); the helpers and `TELNET_GAMES` (Task 15); `startTelnetStub`, `loginScript` (Task 12).
- Produces: the page at `/connect`, using `Base.astro` unchanged. Elements the tests and later projects rely on:

| Element | Details |
|---------|---------|
| `h2` | `Connect to a game` |
| `#connect-chooser` | the choosing view |
| `#connect-games` | the list; `hidden` when `TELNET_GAMES` is empty. Each game is its name, its description, and a button labelled `Connect to <name>` |
| `#connect-address` | `input type="text"`, visible label `Game address`, placeholder `wss://example.com/ws`, `autocomplete="off"`, `spellcheck="false"` |
| `#connect-address-btn` | button `Connect` |
| `#connect-address-error` | `role="alert"`, empty until there is an error |
| the warning | `MUDdown doesn't run this game. What you type, including passwords, goes to the address above.` |
| `#connect-session` | the playing view, `hidden` until a connection is started |
| `#connect-status` | `role="status"`: `<name or host> · <host> · Connecting…` / `Connected` / `Disconnected` (for a typed address the name is left out) |
| `#connect-toggle` | button `Disconnect` while connecting or connected, `Reconnect` after a close |
| `#connect-back` | button `Choose another game`, shown after a close; returns to the choosing view and clears the output |
| `#connect-output` | `role="log"`, `aria-live="polite"`, `tabindex="0"` |
| `#connect-input` | `aria-label="Game input"`, `autocomplete="off"`, `spellcheck="false"`, not inside a `form` |

Behaviour:
- **Starting.** A game button uses that game's `url` and `encoding`. The address button runs `parseGameAddress`; a problem shows `addressProblemText` in `#connect-address-error` and does nothing else. On load, `gameIdFromHash(location.hash)` matching a listed game moves focus to that game's button and does not connect. Nothing else is read from the URL.
- **Output.** Each message is one `div.term-block` with `data-id` = the message id and content from `renderTextRuns(meta.terminal.lines)`. A message with `replaces` whose target block is still in the output replaces that block in place (new id, new content); otherwise it is appended. A prompt message's block also has class `term-prompt`.
- **Client notices** are `div.client-notice` with `textContent` set (never `innerHTML`): `Connecting to <host>…`, `Connected to <host>.`, and `closeNotice(...)`. The same text goes in `#connect-status`.
- **Scrollback.** After each append, while the output holds more than `MAX_SCROLLBACK_LINES` `.term-line` elements, remove the oldest block.
- **Following.** Scroll to the bottom after an append only if the output was within 4 px of the bottom before it.
- **Input.** Enter sends the box's exact value (no trimming; empty is allowed) with `session.send`, then clears the box. `session.send` comes first, because it may add a prompt block that the echo belongs after. When input is visible: push the value to `CommandHistory`, and echo it as `span.term-echo` (text via `textContent`) appended to the last block if that block is a `term-prompt`, otherwise as a new block. Arrow up and down recall history when input is visible.
- **Hidden input.** On `onInputHidden(true)` set `type="password"`; on `false` set `type="text"`. While hidden: no echo, no history push, arrow keys do not recall history. When input becomes visible because the connection closed, also empty the box.
- **Size.** Measure one character of the output's font with a hidden probe element; compute `terminalSize` from the output's client width and height; pass it to the session at connect and call `session.resize` on a `ResizeObserver`, debounced 250 ms.
- **Bell.** Ignored.
- **Ending.** `Disconnect` disposes the session and shows the disconnected notice for a clean close (`code: 1000`, `opened: true`). `Reconnect` starts a new session to the same address and keeps the output.
- The script uses no `localStorage`, `sessionStorage`, cookies, `fetch` or `XMLHttpRequest`, and never calls `renderMuddown`.

- [ ] **Step 1: Write the browser tests** — `connect.spec.ts`. It needs `useBrowserServer({ worldDir: FIXTURE_WORLD })` because the site layout calls `/auth/me` on every page. Start one stub per test in the test body and stop it in a `finally`. `open(page)` goes to `E2E_SITE_ORIGIN + "/connect/"`.

  1. *shows the address box and no game list while the list is empty*: heading `Connect to a game` visible; `#connect-games` hidden; `#connect-session` hidden.
  2. *rejects a bad address without connecting*: fill `https://example.com`, click `Connect`: the alert shows `The address must start with wss://.`; `#connect-session` stays hidden.
  3. *plays through a login*: stub with `loginScript({ name: "hero", password: "s3cret" })`. Fill the stub's `url`, click `Connect`. Then, in order:
     - `#connect-status` contains `Connected` and the stub's host;
     - the log contains `Welcome to the Stub MUD`; `#connect-output .fg-2` has text `Welcome`;
     - the log contains `Choice [1]:`; type `1`, Enter; the log contains `Give your character name:`; type `hero`, Enter;
     - the log contains `Password:`; `#connect-input` has `type="password"`; type `s3cret`, Enter;
     - the log contains `The Stub Room`; `#connect-input` has `type="text"`;
     - `#connect-output` does not contain `s3cret`; pressing ArrowUp puts `hero` in the box, not `s3cret`;
     - the log contains the literal text `<script>alert(1)</script> [x](cmd:drop all) :::room`;
     - `#connect-output a`, `#connect-output script` and `#connect-output img` each have count 0;
     - `stub.problems()` is `[]`.
  4. *stores nothing*: script `[{ send: "hi\r\n" }, { expect: "x\r\n" }, { send: "ok\r\n" }]`. Connect, wait for `hi`, type `x`, Enter, wait for `ok`. Then `page.evaluate(() => localStorage.length + sessionStorage.length)` is 0 and `page.context().cookies()` has no cookie for the site origin.
  5. *shows a disconnect and offers to reconnect*: script `[{ send: "bye\r\n" }, { close: 4000 }]`. After connecting: a `.client-notice` contains `Disconnected from`; `#connect-status` contains `Disconnected`; the `Reconnect` button is visible; clicking it makes `stub.connections()` reach 2.
  6. *returns hidden input to visible and empties it when the connection drops*: script `[{ send: "Password: " }, { send: Uint8Array.from([255, 251, 1]) }, { expect: Uint8Array.from([255, 253, 1]) }, { wait: 300 }, { close: 1000 }]`. Wait for `type="password"`, type `secret` without pressing Enter; after the close `#connect-input` has `type="text"` and an empty value, and the log does not contain `secret`.
  7. *keeps at most 5,000 lines*: script sends 5,200 numbered lines (`line 0001` …) in frames of 400 lines. Wait for the log to contain `line 5200`; `#connect-output .term-line` count is at most 5,000; the log does not contain `line 0001`.
  8. *does not connect from a link*: go to `/connect/#game=nope` and `/connect/?url=wss://example.com`; `#connect-session` stays hidden and `#connect-address` is empty.

  No browser test connects to an address where nothing is listening. Chromium logs a failed WebSocket handshake as a console error, the `page` fixture fails a test on any console error, and it has no way to declare one as expected. That path is covered below the page instead: `closeNotice` (Task 15), one close with `opened: false` (Task 11 test 3, Task 14), and the page shows every close through the same code that test 5 exercises. For the same reason no browser test uses `subprotocol: "none"`.

- [ ] **Step 2: Run to verify failure** — `npx turbo run build --filter=@muddown/website && npx turbo run test:browser` → the new spec FAILS (404 for `/connect/`).
- [ ] **Step 3: Write `connect.astro`.** Model the page section and script layout on `play.astro` (a `<section>` inside `<Base title="Connect">`, one `<script>` importing from `@muddown/client` and `../lib/connect.ts`). Do not give the section the class `play-section`: the layout shows the `/play` settings gear for it.
- [ ] **Step 4: Verify** — `npx turbo run build test:browser` → PASS, then `npm run test:all` → PASS.
- [ ] **Step 5: Check by hand** — `cd apps/website && npm run dev`, and in another terminal `node packages/harness/dist/cli.js relay --target localhost:<port>` against any local telnet server if one is to hand (Task 18 does this properly against StickMUD). Look at: colours readable on the dark background; a long line wraps; a client notice cannot be mistaken for game text; tabbing reaches the address box, the buttons, the log and the input in a sensible order.
- [ ] **Step 6: Commit** — `git add apps/website packages/e2e && git commit -s -m "feat(website): connect page for telnet games"`

### Task 17: Privacy and the nginx policy

**Files:**
- Modify: `apps/website/src/pages/privacy.astro`, `packages/server/tests/privacy-compliance.test.ts`, `.github/skills/privacy/SKILL.md`, `deploy/nginx/muddown.conf`, `deploy/setup.sh`, `deploy/patch-nginx.sh`, `turbo.json`
- Create: `deploy/nginx/security-headers-connect.conf`, `packages/server/tests/deploy-nginx.test.ts`

**Interfaces:**
- Produces: `deploy/nginx/security-headers-connect.conf` — the same `add_header` lines as `security-headers.conf` except that `connect-src` is `'self' wss:`. Its header comment says what it is for, that it must otherwise stay identical to `security-headers.conf`, and that it is installed as `/etc/nginx/snippets/muddown-security-headers-connect.conf`.
- Produces in `muddown.conf`, after `location /`:

```nginx
    # --- Connect page: may open a WebSocket to any game server ---
    location ^~ /connect {
        include snippets/muddown-security-headers-connect.conf;
        try_files $uri $uri/ $uri/index.html =404;
    }
```

- [ ] **Step 1: Write the failing tests.**

  In a new `deploy-nginx.test.ts` (read files relative to the repository root the way `privacy-compliance.test.ts`'s `readSource` does):
  - *the connect snippet differs from the site snippet only in connect-src*: take the `add_header` lines of both files; replace the `connect-src …;` directive in each with a placeholder; the two lists are equal. The site file's directive is `connect-src 'self' wss://muddown.com wss://www.muddown.com;` and the connect file's is `connect-src 'self' wss:;`.
  - *the site config serves /connect with the connect snippet*: `muddown.conf` contains a `location ^~ /connect` block that includes `snippets/muddown-security-headers-connect.conf`.
  - *both install scripts copy the connect snippet*: `setup.sh` and `patch-nginx.sh` each mention `security-headers-connect.conf` and `muddown-security-headers-connect.conf`.

  In `privacy-compliance.test.ts`, a new `describe("connect page keeps sessions off MUDdown's servers")` reading `apps/website/src/pages/connect.astro`:
  - *stores nothing*: the source does not match `/localStorage|sessionStorage|document\.cookie/`.
  - *makes no requests of its own*: the source does not match `/fetch\(|XMLHttpRequest|sendBeacon/`.
  - *never renders game text as markup*: the source does not contain `renderMuddown`.
  - *the policy describes the page*: `privacy.astro` contains `Connecting to Other Games`.

- [ ] **Step 2: Run to verify failure** — `cd packages/server && npx vitest run tests/deploy-nginx.test.ts tests/privacy-compliance.test.ts` → the new nginx tests and the policy test FAIL.
- [ ] **Step 3: Make the nginx changes.** In `setup.sh` and `patch-nginx.sh`, find every place the existing headers snippet is named (source variable, target variable, copy, backup, diff or report output) and handle the connect snippet the same way beside it. In `patch-nginx.sh`'s closing output, add one sentence: the `/connect` location must be merged into the live site config by hand, because that file is edited by certbot.
- [ ] **Step 4: Make the privacy changes.** In `privacy.astro`, add a section before "Linked Websites":

  > **Connecting to Other Games** — The Connect page lets you play games that MUDdown does not run. When you connect, your browser opens a connection straight to the game you chose. MUDdown's servers are not part of that connection and receive nothing about it: not which game you chose, and not what you type or read. The game's operator sees your IP address and everything you send, including any password you enter, and their own privacy policy applies. Opening the Connect page itself is an ordinary visit to this website. The page stores nothing in your browser.

  Set the revision date in the last paragraph to the date of this change. In the `privacy` skill, add the Connect page to the tables it keeps (no local storage keys; direct connections to third-party game servers) and add "a page that connects to third parties" to its checklist, pointing at the new tests.
- [ ] **Step 5: Make the tests' inputs visible to the cache.** In `turbo.json`, extend `@muddown/server#test` `inputs` with `"$TURBO_ROOT$/deploy/nginx/**"`, `"$TURBO_ROOT$/deploy/*.sh"` and `"$TURBO_ROOT$/apps/website/src/pages/**"`.
- [ ] **Step 6: Verify** — `npx turbo run test --filter=@muddown/server` → PASS; `bash -n deploy/setup.sh && bash -n deploy/patch-nginx.sh` → no output; `npm run test:all` → PASS.
- [ ] **Step 7: Commit** — `git add apps/website packages/server .github/skills/privacy deploy turbo.json && git commit -s -m "feat(website): privacy text and nginx policy for the connect page"`

### Task 18: Check against the real game (gates this layer)

The stub is written from the spec, so the suites prove the client agrees with the spec, not with StickMUD. This task is a session against StickMUD's private test server on this machine. It changes no MUDdown file unless it finds a difference.

- [ ] **Step 1: Start the game.** In `/Users/mconley/GitHub/StickMUD`, read `tests/README.md` and `AGENTS.md` for `scripts/harness serve`, start it, and note the telnet port and the test accounts it prints. Do not modify anything in that repository. If the server cannot be started (for example the driver is not built), stop and tell the owner; do not skip this task.
- [ ] **Step 2: Start the relay and the site.** `node packages/harness/dist/cli.js relay --target localhost:<telnet port>` and, in `apps/website`, `npm run dev`.
- [ ] **Step 3: Play a session** at `http://localhost:4321/connect/` using the relay's `wsUrl`, in a browser driven by hand or by a throwaway Playwright script kept outside the repository. Check each of these and write down what happened:
  1. The login screen appears with no three-second wait.
  2. The banner is coloured.
  3. `Choice [1]:` appears as a prompt, within about a quarter of a second of the screen being drawn.
  4. Logging in with a test account by the text prompts works; the password box is masked and the password is not in the output or history.
  5. After login, the room description shows with colour, and lines that the game ends with a bare `LF` are separate lines.
  6. The `> ` prompt appears, and typed commands echo after it.
  7. A long help file pages: the `More` prompt appears and an empty Enter advances it.
  8. A character above U+007F (for example `say café`) comes back correctly.
  9. Resizing the window, then running a command whose output depends on width, uses the new width.
  10. `quit` ends the session with a disconnect notice.
- [ ] **Step 4: Fix differences.** For each thing that differs from the spec's "On the wire from StickMUD" facts: fix the client with a failing test first, and change `loginScript` so the stub does what the real game did, as bytes and timing with invented text. Record each difference in the spec's research section in one line. Run `npm run test:all`.
- [ ] **Step 5: Report** the ten results to the owner, and commit any fixes — `git commit -s -m "fix(telnet): match StickMUD's behaviour on <what>"`. If nothing differed there is nothing to commit; say so.

---

## Layer 6 — Documentation (branch `telnet/docs`)

### Task 19: Agent instructions, skill, project plan

**Files:**
- Modify: `AGENTS.md`, `PROJECT_PLAN.md`
- Create: `.github/skills/telnet-client/SKILL.md`, symlink `.claude/skills/telnet-client/SKILL.md` → `../../../.github/skills/telnet-client/SKILL.md`

- [ ] **Step 1: Create the branch** — `git switch -c telnet/docs`
- [ ] **Step 2: `AGENTS.md`.** Architecture table: add `packages/telnet` — "Telnet client protocol and terminal text (parser, negotiation, decoder, colour codes, lines and prompts); no DOM". Extend the `packages/client` row's list with "telnet session, terminal text renderer". Dependency graph: `telnet` → `shared`; `client` → `telnet`, `shared`; `e2e` gains `client`. Skills table: add `telnet-client`. Do not touch the other sections.
- [ ] **Step 3: The skill.** Frontmatter `name: telnet-client` and a `description` that starts with "Use when". Sections: what the four stages are and where each lives; how to enable or refuse a telnet option (the table in `negotiator.ts`, the test file to extend); how to add an escape sequence or SGR code; how an OSC reaches a consumer (for projects 2 and 3); the rules for untrusted output (render from `meta.terminal`, never `renderMuddown`; text only through `escapeHtml` or `textContent`; only checked numbers in `style`; no links from game text; client notices are `client-notice` rows); the stub game and `loginScript`; the stand-in relay; the rule that no captured game text is committed. Link the spec.
- [ ] **Step 4: `PROJECT_PLAN.md`.** Add a phase after the last numbered one, "Telnet Games in MUDdown Clients", with the six projects from the spec as a checklist (project 1 ticked) and links to the spec, StickMUD/mudrelay#1 and this plan. Under Phases 7 and 8, add one sentence each saying they predate the owner's standards work and are superseded where they overlap this track.
- [ ] **Step 5: Verify** — `ls -l .claude/skills/telnet-client/SKILL.md` shows the symlink resolving; `npm run test:all` → PASS.
- [ ] **Step 6: Commit** — `git add AGENTS.md PROJECT_PLAN.md .github/skills/telnet-client .claude/skills/telnet-client && git commit -s -m "docs: telnet client skill and project plan entry"`

### Task 20: Shipping (owner-gated)

Every step here that pushes, opens, or closes something on GitHub needs the owner's go-ahead in the conversation at that moment. Do not merge anything.

- [ ] **Step 1: Final review** — run `superpowers:requesting-code-review` over `main..telnet/docs`, one layer at a time (`main..telnet/protocol`, `telnet/protocol..telnet/text`, and so on).
- [ ] **Step 2: Review each layer** with `/pr-review-toolkit:review-pr`, bottom to top, scoped to that layer's own diff, and fix findings on the layer that introduced them (see the `stacked-prs` skill, "Reviews").
- [ ] **Step 3: Open the stack** following the `stacked-prs` skill, Workflow B (branches already exist): `gh stack init telnet/protocol telnet/text telnet/session telnet/harness telnet/connect-page telnet/docs`; rebase onto current `main`; push the six branches to `origin`; `gh stack link --open --remote origin` bottom to top. Titles:
  1. `feat(telnet): telnet client protocol package`
  2. `feat(telnet): colour codes, lines and prompts`
  3. `feat(client): telnet session and terminal text rendering`
  4. `test(harness): stub telnet game and protocol suite`
  5. `feat(website): connect page for telnet games`
  6. `docs: telnet client skill and project plan entry`

  Bodies summarize the layer and link the spec.
- [ ] **Step 4: Run `/code-review:code-review <pr>`** on each pull request, bottom to top.
- [ ] **Step 5: Check CI ran on all six pull requests**, including the `e2e` and `browser` jobs.
- [ ] **Step 6: Tell the owner what going live still needs**: `mudrelay` released; StickMUD's side (StickMUD/StickMUD#3153) live in production; the nginx snippet installed and the `/connect` location merged by hand on the server; then one small pull request adding StickMUD to `TELNET_GAMES`, the navigation link in `Base.astro`, and the features-page entry.
- [ ] **Step 7: After the whole stack merges**, run the `wiki-sync` subagent on the merged diff and report which wiki pages need updates.
