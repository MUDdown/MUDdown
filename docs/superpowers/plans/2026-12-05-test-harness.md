# End-to-End Test Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every test file and every agent a private MUDdown server, and ship a first suite that plays the game over WebSockets and in a real browser.

**Architecture:** The built server runs as a child process per test file on an ephemeral port with a temp SQLite database and seeded dice. A new `@muddown/harness` package launches it, plays it through a raw `ws` session that relies on a new per-command acknowledgement envelope, and fails tests on undeclared server stderr. A new `@muddown/e2e` package holds a vitest protocol suite on a fixture world and a Playwright browser suite on the built website.

**Tech Stack:** TypeScript (strict, ES2022, ESM), Node 22, `ws`, `better-sqlite3` (via the server's `SqliteDatabase`), vitest 5, `@playwright/test` (Chromium), Turborepo, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-05-test-harness-design.md` — read it before any task.

## Global Constraints

- TypeScript strict; `import type` for type-only imports; `node:` prefix for built-ins; `.js` extensions in relative imports; no `any`; no `as` where a type guard works.
- New pure server logic goes in `packages/server/src/helpers.ts` (exported) with a vitest unit test in `packages/server/tests/`.
- Every commit uses `git commit -s`. No `Co-Authored-By` trailers, no "Generated with" footers, in commits or pull requests.
- Never run `git push --force`, `git reset --hard`, `git clean -f`, `git restore .`, `git checkout .`, `git branch -D`, or `--no-verify`.
- Do not fix product behavior the suite reveals as wrong. Pin it with `it.fails("<what> (#<issue>)", ...)` and report it.
- A failing test may not be made to pass by skipping it, retrying it, adding a sleep, loosening its assertion, or declaring its error as expected. Three failed attempts at one failure: stop and ask the owner.
- No test or harness code may touch port 3300, the repo's `muddown.sqlite`, or the network beyond `localhost`.
- Wire additions use exactly these `meta` keys: `commandId` (string), `commandDone` (`true`), `ready` (`true`).
- Environment variables added: `MUDDOWN_SEED`, `MUDDOWN_WORLD_DIR`. `PORT=0` means "pick a free port".
- Server URLs in the harness use the host `localhost` (never `127.0.0.1`), so browser cookies and CORS see one site.
- Do not change `packages/client`.
- Work happens in the worktree `.claude/worktrees/test-harness`. Each layer is its own branch, created from the previous layer's branch: `harness/server-seams` → `harness/core` → `harness/protocol-suite` → `harness/browser-suite`. Do not push; Task 18 handles shipping.
- Before creating rooms, items or NPCs for the fixture world, read the `room-creation`, `item-creation` and `npc-creation` skills. Before touching the wire format, read `muddown-format`.

## Review Focus

Failure modes the spec implies that are most likely to bite a user of the harness. Each has a test in the task named.

1. **The server dies mid-test.** `command()` and `waitFor()` reject at once with the exit code and the last stderr lines; they do not hang until timeout. (Task 7)
2. **The server build is missing or the entry point cannot be resolved.** `startServer` rejects with a message naming the build command; the CLI exits 2. (Tasks 6, 9)
3. **The test runner is killed without running `afterAll`.** No server process is left behind. (Task 6)
4. **A client sends a `command` with a missing, empty, non-string or oversized `id`.** The server handles the command, sends no ack, and logs nothing to stderr. (Task 3)
5. **Another player's broadcast arrives while a command is in flight.** The ack is matched by `commandId`, never by position, and the broadcast is not mistaken for the end of the reply. (Task 7)

---

## Layer 1 — Server seams (branch `harness/server-seams`)

### Task 1: Ephemeral port, world directory, database entry point

**Files:**
- Modify: `packages/server/src/helpers.ts` (add `resolvePort`)
- Modify: `packages/server/src/index.ts:129` (`PORT`), `:131` (`loadWorld`), `:391-395` (listen log)
- Modify: `packages/server/package.json` (add `exports`)
- Test: `packages/server/tests/resolve-port.test.ts`
- Commit also: `docs/superpowers/specs/2026-12-05-test-harness-design.md`, `docs/superpowers/plans/2026-12-05-test-harness.md`

**Interfaces:**
- Produces: `resolvePort(raw: string | undefined): number`.
- Produces: startup stdout line `MUDdown server listening on http://localhost:<bound port>` where `<bound port>` is the port actually bound.
- Produces: env `MUDDOWN_WORLD_DIR` — passed to `loadWorld(dir)`; empty or unset means the default world.
- Produces: package exports `"."` → `./dist/index.js` and `"./db"` → `./dist/db/index.js` (with `types`).

- [ ] **Step 1: Create the branch**

```bash
git switch -c harness/server-seams
```

- [ ] **Step 2: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import { resolvePort } from "../src/helpers.js";

describe("resolvePort", () => {
  it("returns 0 for '0' so the OS picks a free port", () => expect(resolvePort("0")).toBe(0));
  it("returns a valid port unchanged", () => expect(resolvePort("4000")).toBe(4000));
  it.each([undefined, "", "abc", "-1", "65536", "3300.5"])("falls back to 3300 for %s", (raw) => {
    expect(resolvePort(raw)).toBe(3300);
  });
});
```

- [ ] **Step 3: Run it to verify it fails**

Run: `cd packages/server && npx vitest run tests/resolve-port.test.ts`
Expected: FAIL — `resolvePort` is not exported.

- [ ] **Step 4: Implement `resolvePort` in `helpers.ts`** — integers 0–65535 are accepted; anything else is 3300.

- [ ] **Step 5: Wire it in `index.ts`**

- `const PORT = resolvePort(process.env.PORT);`
- `const world: WorldMap = loadWorld(process.env.MUDDOWN_WORLD_DIR || undefined);`
- In the `server.listen` callback, read the bound port from `server.address()` (it is an object with `port` for TCP) and use it in both URL log lines.

- [ ] **Step 6: Add `exports` to `packages/server/package.json`**

```json
"exports": {
  ".": "./dist/index.js",
  "./db": { "types": "./dist/db/index.d.ts", "import": "./dist/db/index.js" }
}
```

- [ ] **Step 7: Verify**

Run: `npx turbo run build test --filter=@muddown/server`
Expected: all pass.

Run (from `packages/server`): `PORT=0 MUDDOWN_DB="$(mktemp -d)/t.sqlite" node dist/index.js` and stop it with Ctrl-C.
Expected: the listening line shows a non-zero port that is not 3300; exit is clean.

- [ ] **Step 8: Commit**

```bash
git add packages/server docs/superpowers
git commit -s -m "feat(server): ephemeral port, world directory override, db entry point"
```

### Task 2: Seeded random

**Files:**
- Modify: `packages/server/src/helpers.ts` (`rollD20`, `rollDice`, the two `rng: () => number = Math.random` defaults)
- Modify: `packages/server/src/index.ts` (three `Math.random` sites: guest name ~`:515`, static hint ~`:1071`, flee direction ~`:1646`; seed wiring near the other env reads ~`:96`)
- Test: `packages/server/tests/seeded-random.test.ts`

**Interfaces:**
- Produces, all in `helpers.ts`:
  - `parseSeed(raw: string | undefined): number | undefined` — an integer 0…4294967295, else `undefined`.
  - `seedRandom(seed: number): void` — installs a mulberry32 generator as the module's source.
  - `resetRandom(): void` — restores `Math.random`.
  - `random(): number` — the current source; every server random choice calls this.
- Produces: stdout line `[seed] deterministic random seed=<n>` when a seed is active; a `console.warn` when `MUDDOWN_SEED` is set but invalid (the server then runs unseeded).

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect, afterEach } from "vitest";
import { parseSeed, seedRandom, resetRandom, random, rollD20, rollDice, resolveAttack } from "../src/helpers.js";

afterEach(() => resetRandom());

describe("parseSeed", () => {
  it.each([["0", 0], ["1", 1], ["4294967295", 4294967295]])("accepts %s", (raw, n) => expect(parseSeed(raw)).toBe(n));
  it.each([undefined, "", "abc", "-1", "1.5", "4294967296"])("rejects %s", (raw) => expect(parseSeed(raw)).toBeUndefined());
});

describe("seeded random", () => {
  const draw = (n: number) => Array.from({ length: n }, () => random());
  it("repeats the same sequence for the same seed", () => {
    seedRandom(42); const a = draw(20);
    seedRandom(42); const b = draw(20);
    expect(a).toEqual(b);
  });
  it("differs between seeds", () => {
    seedRandom(1); const a = draw(20);
    seedRandom(2); const b = draw(20);
    expect(a).not.toEqual(b);
  });
  it("stays in [0, 1)", () => {
    seedRandom(7);
    for (const v of draw(1000)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  });
  it("drives the dice", () => {
    seedRandom(3); const a = [rollD20(), rollDice("2d6+1").total, resolveAttack(2, "1d6", 10)];
    seedRandom(3); const b = [rollD20(), rollDice("2d6+1").total, resolveAttack(2, "1d6", 10)];
    expect(a).toEqual(b);
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/server && npx vitest run tests/seeded-random.test.ts`
Expected: FAIL — the functions are not exported.

- [ ] **Step 3: Implement the four functions and replace every `Math.random` in `helpers.ts` and `index.ts` with `random()`** (the `rng` parameter defaults become `random`).

- [ ] **Step 4: Wire the seed in `index.ts`** — read `MUDDOWN_SEED` once at startup; valid → `seedRandom` and the `[seed]` log line; set-but-invalid → `console.warn`.

- [ ] **Step 5: Verify**

Run: `npx turbo run build test --filter=@muddown/server`
Expected: all pass. `grep -n "Math.random" packages/server/src/*.ts` shows only the default inside `resetRandom`/the generator holder and comments.

- [ ] **Step 6: Commit**

```bash
git add packages/server
git commit -s -m "feat(server): MUDDOWN_SEED for deterministic random choices"
```

### Task 3: Command acknowledgement and connect-ready marker

**Files:**
- Modify: `packages/shared/src/index.ts:111-117` (`ServerMessage.meta`)
- Modify: `packages/server/src/helpers.ts` (add two functions)
- Modify: `packages/server/src/index.ts:586-615` (the `ws.on("message")` handler), `:584` and `:1785-1795` (`sendInventoryState`)
- Modify: `packages/mcp/src/bridge.ts:154-181` (`handleServerMessage`)
- Modify: `packages/spec/SPECIFICATION.md` (new §6.4 after §6.3's last subsection, before §7)
- Test: `packages/server/tests/command-ack.test.ts`, `packages/mcp/tests/bridge.test.ts`

**Interfaces:**
- Produces in `@muddown/shared`: `meta?: { inventoryState?: WireInventoryState; commandId?: string; commandDone?: true; ready?: true; [key: string]: unknown }`.
- Produces in `helpers.ts`:
  - `ackableCommandId(msg: unknown): string | undefined` — the `id` when `msg` is an object with `type === "command"` and `id` is a string of length 1…128; otherwise `undefined`.
  - `buildCommandAck(commandId: string): ServerMessage` — `{ v: 1, id: <new uuid>, type: "system", timestamp: <now ISO>, muddown: "", meta: { commandId, commandDone: true } }`.
- Produces on the wire: one ack after each acked command's handler settles (resolved or rejected), after any "internal error" message; the last connect-burst envelope carries `meta.ready: true` alongside `meta.inventoryState`.

- [ ] **Step 1: Write the failing server tests**

```ts
import { describe, it, expect } from "vitest";
import { ackableCommandId, buildCommandAck } from "../src/helpers.js";

describe("ackableCommandId", () => {
  const base = { v: 1, type: "command", timestamp: "2026-12-05T00:00:00Z", command: "look" };
  it("returns the id of a command", () => expect(ackableCommandId({ ...base, id: "abc" })).toBe("abc"));
  it("accepts a 128-character id", () => expect(ackableCommandId({ ...base, id: "x".repeat(128) })).toBe("x".repeat(128)));
  it.each([
    ["missing id", { ...base }],
    ["empty id", { ...base, id: "" }],
    ["numeric id", { ...base, id: 7 }],
    ["129-character id", { ...base, id: "x".repeat(129) }],
    ["ping", { ...base, type: "ping", id: "abc" }],
    ["input", { ...base, type: "input", id: "abc" }],
    ["null", null],
    ["a string", "look"],
  ])("returns undefined for %s", (_label, msg) => expect(ackableCommandId(msg)).toBeUndefined());
});

describe("buildCommandAck", () => {
  it("builds an empty system envelope tagged with the command id", () => {
    const ack = buildCommandAck("abc");
    expect(ack).toMatchObject({ v: 1, type: "system", muddown: "", meta: { commandId: "abc", commandDone: true } });
    expect(ack.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isNaN(Date.parse(ack.timestamp))).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/server && npx vitest run tests/command-ack.test.ts`
Expected: FAIL — the functions are not exported.

- [ ] **Step 3: Extend the `meta` type in `packages/shared/src/index.ts` and implement the two helpers.**

- [ ] **Step 4: Wire the ack in the message handler** — compute `ackableCommandId(msg)` after the JSON parse; chain `.finally(...)` after the existing `.catch(...)` on `handleCommand(ws, msg)` and send `buildCommandAck(id)` there when an id was found. The rate-limit early return and the invalid-JSON early return stay un-acked. `send()` already drops envelopes for a socket that is not open, which is what makes `quit` un-acked; add no special case.

- [ ] **Step 5: Wire `ready`** — give `sendInventoryState` a third parameter `ready = false` that adds `ready: true` to `meta`; pass `true` only at the connect call site (`:584`).

- [ ] **Step 6: Write the failing MCP bridge test** in `packages/mcp/tests/bridge.test.ts`, following that file's existing way of feeding server messages to a `GameBridge`:

Test name: `"does not resolve a pending command on a commandDone ack"`. Start a command, deliver `{ v: 1, id: "a", type: "system", timestamp, muddown: "", meta: { commandId: "old", commandDone: true } }`, then deliver a `room` envelope with `muddown: ":::room{id=\"x\"}\n# X\n:::"`. Assert the command's promise resolves with the room's `muddown`, not `""`.

- [ ] **Step 7: Run it to verify it fails, then make `handleServerMessage` return before the pending-command resolution when `msg.meta?.commandDone === true`.** Run again; expected PASS.

- [ ] **Step 8: Add §6.4 to the specification**

```markdown
### 6.4 Command Completion and Connection Readiness

A server SHOULD tell a client when it has finished handling a command.

**Command acknowledgement.** When the handler for a `command` message returns, the server sends the originating client one `system` envelope with an empty `muddown` and:

| `meta` key | Type | Meaning |
|------------|------|---------|
| `commandId` | string | The `id` of the client message being acknowledged |
| `commandDone` | `true` | Every envelope the handler sent for that command precedes this one |

- Output the handler awaits is sent before the acknowledgement. Output produced later (deferred narrative, timers, other players' actions) MAY arrive after it.
- A command whose `id` is missing, empty, not a string, or longer than 128 UTF-16 code units is handled but not acknowledged.
- Messages dropped by rate limiting (§6.3.2) are not acknowledged.
- A command that closes the connection is not acknowledged; the close is the completion signal.
- `input` and `ping` messages are not acknowledged.

**Connection readiness.** The last envelope a server sends unprompted after a connection opens carries `meta.ready: true`. A client MAY wait for it before sending its first command.

Clients MUST ignore `meta` keys they do not recognise, and MUST NOT render an envelope whose `muddown` is empty.
```

Check the §6.3.2 cross-reference resolves to the rate-limiting subsection; correct the number if it differs.

- [ ] **Step 9: Verify**

Run: `npx turbo run build test`
Expected: all pass (the shared type change rebuilds every dependent).

Also read `packages/server/src/compliance.ts:76-100`, the other raw consumer of the wire, and confirm an empty-`muddown` system envelope does not change its verdicts; say what you found in your report.

- [ ] **Step 10: Commit**

```bash
git add packages/shared packages/server packages/mcp packages/spec
git commit -s -m "feat(server): acknowledge commands and mark the connect burst ready"
```

---

## Layer 2 — The harness (branch `harness/core`)

### Task 4: Package scaffold and envelope validator

**Files:**
- Create: `packages/harness/package.json`, `tsconfig.json`, `vitest.config.ts`, `src/index.ts`, `src/envelope.ts`
- Test: `packages/harness/tests/envelope.test.ts`

**Interfaces:**
- Produces: package `@muddown/harness` — `private: true`, `type: "module"`, `main`/`types` → `dist/index.*`, `exports` for `"."` and `"./vitest"` (→ `dist/vitest.js`), `bin: { "muddown-harness": "./dist/cli.js" }`, scripts `build: tsc`, `test: vitest run`, `clean`. Dependencies: `@muddown/server`, `@muddown/shared`, `@muddown/parser` (`*`), `ws`. Dev: `vitest`, `@types/ws`. `vitest.config.ts` sets `testTimeout: 15_000`. The harness's own tests run under the ordinary `test` task (they start real servers, each in well under a second), so this layer has CI coverage before the `e2e` job exists; the spec's "`turbo run test` stays unit-only" holds for every other package.
- Produces in `src/envelope.ts`: `validateEnvelope(raw: string): ServerMessage` — throws `EnvelopeError` (exported class, `message` names the failed rule and quotes the first 200 characters of `raw`).

Rules, in order: `raw` is JSON; it is an object; `v === 1`; `id` is a non-empty string; `type` is one of `room | combat | dialogue | system | narrative`; `timestamp` is a string `Date.parse` accepts; `muddown` is a string; `meta` is absent or a plain object; when `muddown` is non-empty, `parse(muddown)` from `@muddown/parser` does not throw and, for every type except `narrative`, yields at least one block.

- [ ] **Step 1: Create the branch** — `git switch -c harness/core`

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { validateEnvelope, EnvelopeError } from "../src/envelope.js";

const ok = { v: 1, id: "1", type: "system", timestamp: "2026-12-05T00:00:00.000Z", muddown: ":::system{type=\"notification\"}\nHi\n:::" };
const enc = (o: unknown) => JSON.stringify(o);

describe("validateEnvelope", () => {
  it("returns a valid envelope", () => expect(validateEnvelope(enc(ok))).toEqual(ok));
  it("accepts an empty muddown with meta", () => {
    expect(validateEnvelope(enc({ ...ok, muddown: "", meta: { ready: true } })).meta).toEqual({ ready: true });
  });
  it("accepts narrative without a container block", () => {
    expect(() => validateEnvelope(enc({ ...ok, type: "narrative", muddown: "The wind howls." }))).not.toThrow();
  });
  it.each([
    ["not JSON", "{oops"],
    ["wrong version", enc({ ...ok, v: 2 })],
    ["empty id", enc({ ...ok, id: "" })],
    ["unknown type", enc({ ...ok, type: "chat" })],
    ["bad timestamp", enc({ ...ok, timestamp: "yesterday" })],
    ["non-string muddown", enc({ ...ok, muddown: 5 })],
    ["array meta", enc({ ...ok, meta: [] })],
    ["system text with no block", enc({ ...ok, muddown: "plain text" })],
  ])("rejects %s", (_label, raw) => expect(() => validateEnvelope(raw)).toThrow(EnvelopeError));
});
```

- [ ] **Step 3: Run to verify failure** — `cd packages/harness && npx vitest run` → FAIL (module missing). Run `npm install` at the repo root first so the workspace links.

- [ ] **Step 4: Implement `validateEnvelope`; export it and `EnvelopeError` from `src/index.ts`.**

- [ ] **Step 5: Verify** — `npx turbo run build test --filter=@muddown/harness` → PASS.

- [ ] **Step 6: Commit** — `git add packages/harness package-lock.json && git commit -s -m "feat(harness): package scaffold and envelope validator"`

### Task 5: Stderr watch

**Files:**
- Create: `packages/harness/src/stderr-watch.ts`
- Test: `packages/harness/tests/stderr-watch.test.ts`

**Interfaces:**
- Produces:

```ts
export class StderrWatch {
  /** Feed raw stderr chunks; lines are split on \n, blank lines dropped. */
  push(chunk: string): void;
  /** Mark boot as finished. Lines pushed before this are boot lines. */
  endBoot(): void;
  /** Boot lines other than the two exact no-OAuth notice lines. */
  unexpectedBootLines(): string[];
  /** Declare a pattern as expected until clearExpectations(). */
  expect(pattern: RegExp): void;
  clearExpectations(): void;
  /** Post-boot lines not matching a declared pattern, removed from the watch as they are returned. */
  takeUnexpected(): string[];
  /** The last n lines seen, for error messages. */
  tail(n: number): string[];
}
```

The two exempt boot lines are exactly:
`No OAuth/OIDC providers configured — players will connect as anonymous guests.` and
`Set DISCORD_CLIENT_ID/SECRET, GITHUB_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/SECRET, or GOOGLE_CLIENT_ID/SECRET to enable authentication.`

- [ ] **Step 1: Write the failing tests** — one `it` per behavior, with these names and assertions:
  - `"splits chunks into lines across chunk boundaries"`: `push("a\nb"); push("c\n")` after `endBoot()` → `takeUnexpected()` equals `["a", "bc"]`.
  - `"exempts only the exact no-OAuth notice at boot"`: push both notice lines and `"Fatal: x"` before `endBoot()` → `unexpectedBootLines()` equals `["Fatal: x"]`.
  - `"does not exempt the notice after boot"`: push the first notice line after `endBoot()` → `takeUnexpected()` has length 1.
  - `"removes lines matching a declared pattern"`: `expect(/rate-limit/)`, push `"[rate-limit] throttled"` and `"boom"` → `["boom"]`.
  - `"takeUnexpected drains"`: a second call returns `[]`.
  - `"clearExpectations ends a declaration"`: after clearing, the same line is unexpected.
- [ ] **Step 2: Run to verify failure.** `npx vitest run tests/stderr-watch.test.ts` → FAIL.
- [ ] **Step 3: Implement `StderrWatch`.**
- [ ] **Step 4: Run to verify pass.**
- [ ] **Step 5: Commit** — `git commit -s -m "feat(harness): stderr watch"`

### Task 6: Server launcher

**Files:**
- Create: `packages/harness/src/launcher.ts`
- Modify: `packages/harness/src/index.ts`
- Test: `packages/harness/tests/launcher.test.ts`, `packages/harness/tests/fixtures/orphan.mjs`

**Interfaces:**
- Consumes: `StderrWatch` (Task 5); the listening line and env vars from Tasks 1–2.
- Produces:

```ts
export interface StartServerOptions {
  seed?: number;                                  // default 1
  worldDir?: string;                              // default: the server's own world
  websiteOrigin?: string;                         // sets WEBSITE_ORIGIN
  auth?: boolean;                                 // default false; true sets placeholder GitHub OAuth env
  rateLimit?: { burst: number; refill: number };  // default { burst: 1000, refill: 1000 }
  env?: Record<string, string>;                   // extra env, applied last
  bootTimeout?: number;                           // default 10_000 ms
}

export class HarnessError extends Error {}        // harness failures (exit code 2 territory)

export interface ServerProcess {
  readonly httpUrl: string;   // http://localhost:<port>
  readonly wsUrl: string;     // ws://localhost:<port>
  readonly dbPath: string;
  readonly pid: number;
  readonly stderr: StderrWatch;
  /** Resolves with the exit code when the process exits for any reason. */
  readonly exited: Promise<number | null>;
  /** SIGTERM, wait for exit. Rejects with HarnessError on a non-zero exit code. */
  stop(): Promise<void>;
}

/** dataDir is created by the caller and never removed here. */
export function launchServer(dataDir: string, options?: StartServerOptions): Promise<ServerProcess>;
```

Launch rules:
- Entry point: `resolveServerEntry(override?: string): string` (exported) returns `override`, else `process.env.MUDDOWN_HARNESS_SERVER_ENTRY`, else `fileURLToPath(import.meta.resolve("@muddown/server"))`. If the file does not exist, reject with `HarnessError("Server build not found at <path>. Run: npx turbo run build --filter=@muddown/server")`.
- Spawn `process.execPath` with that entry, `cwd: dataDir`, not detached, `stdio: ["ignore", "pipe", "pipe"]`.
- The child's env is built from scratch: `PATH` from the parent, `PORT=0`, `MUDDOWN_DB=<dataDir>/game.sqlite`, `MUDDOWN_SEED`, `RATE_LIMIT_BURST`, `RATE_LIMIT_REFILL`, then `MUDDOWN_WORLD_DIR`, `WEBSITE_ORIGIN` when given, then for `auth: true` `GITHUB_CLIENT_ID=harness`, `GITHUB_CLIENT_SECRET=harness`, `GITHUB_CALLBACK_URL=http://localhost/auth/callback`, then `options.env`. Nothing else is inherited.
- Ready when stdout matches `/listening on http:\/\/localhost:(\d+)/`; call `stderr.endBoot()` then. If `stderr.unexpectedBootLines()` is non-empty, the process exits first, or `bootTimeout` passes: kill the child and reject with a `HarnessError` that includes `stderr.tail(20)`.
- Register one `process.on("exit")` handler per launched child that kills it if still running.

- [ ] **Step 1: Write the failing tests**

```ts
// names and assertions; each test makes its own mkdtemp dir and removes it in finally
it("boots on a free port and answers /health")
//   const s = await launchServer(dir); const r = await fetch(s.httpUrl + "/health");
//   expect(r.status).toBe(200); expect(await r.json()).toEqual({ status: "ok", players: 0 });
//   expect(s.httpUrl).not.toContain(":3300"); await s.stop();
it("writes its database inside dataDir")              // existsSync(join(dir, "game.sqlite")) and s.dbPath equals it
it("runs two servers side by side on different ports")
it("boots silently with auth enabled")                // launchServer(dir, { auth: true }); s.stderr.takeUnexpected() equals []
it("serves /auth/ws-ticket only with auth enabled")   // 404 without auth; 401 with auth
it("stop() resolves after a clean exit and exited resolves with 0")
it("rejects with HarnessError when boot writes unexpected stderr")
//   launchServer(dir, { env: { MUDDOWN_SEED: "abc" } }) rejects; message contains "MUDDOWN_SEED"
it("rejects with the build command when the entry point is missing")
//   expect(() => resolveServerEntry("/nonexistent/index.js")).toThrow(/npx turbo run build --filter=@muddown\/server/)
it("leaves no server behind when the parent exits without stop()")
//   run tests/fixtures/orphan.mjs with node; it launches a server, prints its pid, and calls process.exit(0).
//   Read the pid from its stdout; assert process.kill(pid, 0) throws ESRCH (poll with a 2 s deadline using
//   a promise that resolves on the child-of-child's disappearance, not a fixed sleep).
```

- [ ] **Step 2: Run to verify failure** — `npx vitest run tests/launcher.test.ts` → FAIL.
- [ ] **Step 3: Implement `launcher.ts`.**
- [ ] **Step 4: Run to verify pass.** If `auth: true` does not boot silently, read the provider-config block at `packages/server/src/index.ts:244-300` and adjust the placeholder env until it does; do not add an exemption.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(harness): private server launcher"`

### Task 7: Session

**Files:**
- Create: `packages/harness/src/session.ts`
- Modify: `packages/harness/src/index.ts`
- Test: `packages/harness/tests/session.test.ts`

**Interfaces:**
- Consumes: `validateEnvelope`, `launchServer`.
- Produces:

```ts
export interface CommandResult {
  envelopes: ServerMessage[];  // everything received from send to ack, ack included
  replies: ServerMessage[];    // envelopes without the ack
  text: string;                // replies' non-empty muddown joined with "\n\n"
  closed: boolean;             // true when the connection closed before an ack
}

export interface ConnectOptions {
  ticket?: string;
  timeout?: number;                          // default 5000 ms, for connect, command and waitFor
  onProblem?: (problem: string) => void;     // called for each envelope violation
  /** Rejects in-flight waits when it resolves (the server process exiting). */
  serverExited?: Promise<number | null>;
}

export interface Session {
  readonly messages: readonly ServerMessage[];   // every envelope, in arrival order
  readonly closeCode: number | undefined;
  command(text: string, options?: { timeout?: number }): Promise<CommandResult>;
  waitFor(predicate: (m: ServerMessage) => boolean, options?: { timeout?: number }): Promise<ServerMessage>;
  close(): Promise<void>;
}

/** Resolves once the envelope with meta.ready === true has arrived. */
export function connectSession(wsUrl: string, options?: ConnectOptions): Promise<Session>;
```

Semantics:
- The session keeps a cursor into `messages`. `connectSession` leaves it after the `ready` envelope. `command` moves it past the ack. `waitFor` scans from the cursor (so an envelope that arrived before the call still matches), and moves the cursor past the match.
- `command` sends `{ v: 1, id: randomUUID(), type: "command", timestamp, command: text }` and completes on the envelope whose `meta.commandId` equals that id and `meta.commandDone === true`. Other envelopes in between, including other commands' acks, are just collected.
- If the socket closes while a `command` waits: resolve with `closed: true`. If it closes while `waitFor` waits: reject.
- If `serverExited` resolves while anything waits: reject with `HarnessError("Server exited with code <n> while waiting for <what>")`.
- An envelope that fails `validateEnvelope` is reported through `onProblem`, is not added to `messages`, and makes the next `command`/`waitFor` reject with the same text.
- Timeouts reject with a message naming the command or "waitFor" and the number of envelopes received meanwhile.

- [ ] **Step 1: Write the failing tests** — a `beforeAll` launches one server (default world), `afterAll` stops it.

```ts
it("connects as a guest and stops at the ready envelope")
//   const s = await connectSession(server.wsUrl);
//   expect(s.messages.map(m => m.type)).toEqual(["system", "room", "system"]);
//   expect(s.messages[0].muddown).toContain("Welcome to Northkeep");
//   expect(s.messages[2].meta).toMatchObject({ ready: true });
it("returns exactly the replies to a command")
//   const r = await s.command("inventory");
//   expect(r.replies).toHaveLength(1); expect(r.text).toContain('type="inventory"');
//   expect(r.envelopes.at(-1)?.meta).toMatchObject({ commandDone: true }); expect(r.closed).toBe(false);
it("collects every envelope of a multi-envelope reply")
//   const r = await s.command("go north"); expect(r.replies.map(m => m.type)).toEqual(["room", "dialogue"]);
it("acks an unknown command")                // r.text contains "Unknown command"
it("matches the ack by id when another player's broadcast interleaves")   // Review Focus 5
//   two sessions a, b in town-square; start pa = a.command("say hello") and pb = b.command("look") together;
//   both resolve; pb's replies contain a room envelope; b.waitFor(m => m.muddown.includes("hello")) resolves
//   whether the broadcast landed inside or after pb's window (check r.envelopes first, then waitFor).
it("waitFor sees an envelope that arrived before it was called")
it("waitFor rejects on timeout with a count of envelopes seen")   // { timeout: 200 }
it("resolves closed: true when quit closes the connection")
//   const r = await s.command("quit"); expect(r.closed).toBe(true); expect(r.text).toContain("Farewell");
//   expect(s.closeCode).toBe(4001);
it("rejects at once when the server dies mid-command")            // Review Focus 1
//   own server; const p = s.command("look"); process.kill(server.pid, "SIGKILL");
//   start a command after the kill as well; both reject with /Server exited/ well inside the 5 s timeout
//   (assert elapsed < 2000 ms).
it("reports an invalid envelope through onProblem and fails the next command")
//   unit-level: a local ws.WebSocketServer that sends ready, then "{oops"; no game server needed.
```

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement `session.ts` on `ws`.**
- [ ] **Step 4: Run to verify pass.** If the server sends a non-`narrative` envelope without a container block during these tests, do not weaken the test: relax that one validator rule to "parses without throwing", note the command and envelope in your report, and add a pinned `it.fails` in Task 11 for it.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(harness): ack-driven session"`

### Task 8: TestServer — seeded characters, restart, problems

**Files:**
- Create: `packages/harness/src/test-server.ts`, `packages/harness/src/seed.ts`
- Modify: `packages/harness/src/index.ts`
- Test: `packages/harness/tests/test-server.test.ts`

**Interfaces:**
- Consumes: `launchServer`, `connectSession`, `SqliteDatabase` from `@muddown/server/db`, `CLASS_STATS` and record types from `@muddown/shared`.
- Produces:

```ts
export interface SeedCharacterInput {
  name: string;
  characterClass?: CharacterClass;                     // default "warrior"
  currentRoom?: string;                                // default "town-square"
  inventory?: string[];                                // default []
  equipped?: Partial<Record<EquipSlot, string | null>>;
  hp?: number; maxHp?: number;                         // default from CLASS_STATS
  xp?: number;                                         // default 0
}
export interface SeededCharacter { accountId: string; characterId: string; sessionToken: string; name: string }

export interface TestServer {
  readonly httpUrl: string;      // changes after restart()
  readonly wsUrl: string;
  readonly dbPath: string;
  readonly pid: number;
  connect(options?: { as?: SeededCharacter; timeout?: number }): Promise<Session>;
  seedCharacter(input: SeedCharacterInput): SeededCharacter;
  expectError(pattern: RegExp): void;
  /** Undeclared stderr lines and envelope violations so far; drains them and clears expectations. */
  takeProblems(): string[];
  /** Close every session opened through connect(). */
  closeSessions(): Promise<void>;
  /** Stop the process and start a new one on the same database. Sessions are closed first. */
  restart(): Promise<void>;
  /** Close sessions, stop, remove the temp dir. Rejects with HarnessError listing any remaining problems. */
  stop(): Promise<void>;
}
export function startServer(options?: StartServerOptions): Promise<TestServer>;
```

- `startServer` creates the temp dir with `mkdtemp(join(tmpdir(), "muddown-harness-"))`.
- `seedCharacter` opens `SqliteDatabase(dbPath)`, calls `createAccount`, `createCharacter`, `createSession` (token `randomUUID()`, `activeCharacterId` set, `expiresAt` one hour ahead), and closes it. Throws `HarnessError` if the server was not started with `auth: true`.
- `connect({ as })` does `GET <httpUrl>/auth/ws-ticket` with `Authorization: Bearer <sessionToken>`, expects `200 { ticket }`, and connects to `<wsUrl>/?ticket=<ticket>`. The server allows 5 tickets per account per minute; a 429 becomes a `HarnessError` saying so.
- `connect` passes `onProblem` and `serverExited` through.

- [ ] **Step 1: Write the failing tests**

```ts
it("connects a seeded character by ticket")
//   const srv = await startServer({ auth: true });
//   const hero = srv.seedCharacter({ name: "Testhero", characterClass: "rogue" });
//   const s = await srv.connect({ as: hero });
//   expect(s.messages[0].muddown).toContain("Testhero");
it("refuses to seed without auth")                         // HarnessError mentioning auth: true
it("keeps character state across restart()")
//   seed in town-square; connect; await s.command("go north"); await srv.restart();
//   const again = await srv.connect({ as: hero });
//   expect(again.messages.find(m => m.type === "room")?.muddown).toContain('id="iron-gate"');
it("takeProblems returns undeclared stderr and drains")
//   lower the limit: startServer({ rateLimit: { burst: 1, refill: 1 } }); send three commands without awaiting;
//   await a waitFor on the "too quickly" notice; expect(srv.takeProblems().some(l => l.includes("[rate-limit]"))).toBe(true);
//   expect(srv.takeProblems()).toEqual([]);
it("expectError removes a declared line")                  // same setup with srv.expectError(/\[rate-limit\]/) first → []
it("stop() rejects when problems remain")                  // same setup, no takeProblems → stop rejects with /rate-limit/
it("stop() removes the temp directory")                    // existsSync(dirname(dbPath)) is false afterwards
```

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement `seed.ts` and `test-server.ts`.**
- [ ] **Step 4: Run to verify pass.**
- [ ] **Step 5: Commit** — `git commit -s -m "feat(harness): test server with seeded characters and restart"`

### Task 9: Vitest helper and command line

**Files:**
- Create: `packages/harness/src/vitest.ts`, `packages/harness/src/cli.ts`
- Modify: `packages/harness/package.json` (`vitest` moves to `peerDependencies` as optional plus `devDependencies`)
- Test: `packages/harness/tests/use-server.test.ts`, `packages/harness/tests/cli.test.ts`

**Interfaces:**
- Produces in `@muddown/harness/vitest`:

```ts
/** Call at the top of a test file. Registers beforeAll/afterEach/afterAll. */
export function useServer(options?: StartServerOptions): { readonly server: TestServer };
```

  - `beforeAll`: `startServer(options)`.
  - `afterEach`: `await server.closeSessions()`, then `expect(server.takeProblems()).toEqual([])`.
  - `afterAll`: `await server.stop()`.
- Produces the `muddown-harness` binary (`src/cli.ts`, with a `#!/usr/bin/env node` line):
  - `serve [--seed <n>] [--world <dir>] [--auth]` — starts a server, prints exactly one JSON line `{"httpUrl","wsUrl","dbPath","pid","mcpEnv":{"MUDDOWN_SERVER_URL":<wsUrl>}}`, runs until SIGINT/SIGTERM, then stops the server and exits 0.
  - `play --url <wsUrl> <command>...` — connects as a guest, runs the commands in order in one session, prints each command's `text` separated by a blank line, exits 0. A command that times out, or a connection that fails, exits 1 with the reason on stderr.
  - Unknown subcommand or bad flags: usage on stderr, exit 2. A `HarnessError` from startup: message on stderr, exit 2.
  - Export `main(argv: string[]): Promise<number>` so tests can call it without spawning.

- [ ] **Step 1: Write the failing tests**

```ts
// use-server.test.ts
const ctx = useServer();
it("gives each file a running server", async () => {
  const s = await ctx.server.connect();
  expect((await s.command("look")).replies[0].type).toBe("room");
});
it("closed the previous test's sessions", async () => {
  const r = await fetch(ctx.server.httpUrl + "/health");
  expect((await r.json()).players).toBe(0);
});

// cli.test.ts — spawn `node dist/cli.js` (the package is built before tests)
it("serve prints one JSON line and exits 0 on SIGTERM")
//   read the first stdout line; JSON.parse; fetch(httpUrl + "/health") is 200; mcpEnv.MUDDOWN_SERVER_URL === wsUrl;
//   kill SIGTERM; exit code 0; process.kill(json.pid, 0) throws afterwards.
it("play prints replies and exits 0")
//   against the served url: `play --url <wsUrl> look inventory` → stdout contains ':::room' and 'type="inventory"'
it("play exits 1 when the url is unreachable")       // --url ws://localhost:1 look
it("exits 2 with usage on an unknown subcommand")
it("exits 2 naming the build command when the server build is missing")   // Review Focus 2
//   spawn the CLI with MUDDOWN_HARNESS_SERVER_ENTRY=/nonexistent/index.js and `serve`; exit code 2;
//   stderr contains "npx turbo run build --filter=@muddown/server".
```

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement `vitest.ts` and `cli.ts`.**
- [ ] **Step 4: Verify the whole layer** — `npx turbo run build test` → all pass. Run it twice at once in two shells to confirm nothing collides.
- [ ] **Step 5: Commit** — `git commit -s -m "feat(harness): vitest helper and muddown-harness CLI"`

---

## Layer 3 — Protocol suite (branch `harness/protocol-suite`)

### Task 10: Fixture world, e2e package, CI job

**Files:**
- Create: `packages/e2e/package.json`, `tsconfig.json`, `vitest.config.ts`, `protocol/helpers.ts`, `protocol/connect.test.ts`
- Create: `packages/e2e/world/testland/*.md`, `packages/e2e/world/items/*.json`, `packages/e2e/world/npcs/*.json`, `packages/e2e/world/recipes.json`
- Modify: `packages/server/tests/world-integrity.test.ts`, `turbo.json`, root `package.json`, `.github/workflows/ci.yml`

**Interfaces:**
- Produces: package `@muddown/e2e` — private, script `test:e2e: vitest run`, devDependencies `@muddown/harness`, `@muddown/server`, `@muddown/shared` (`*`), `vitest`. `vitest.config.ts`: `include: ["protocol/**/*.test.ts"]`, `testTimeout: 10_000`.
- Produces: turbo task `"test:e2e": { "dependsOn": ["^build"] }`; root script `"test:e2e": "turbo run test:e2e"`; CI job `e2e` (same checkout / setup-node / `npm ci` steps as `build-and-test`, then `npx turbo run test:e2e`).
- Produces in `protocol/helpers.ts`: `export const FIXTURE_WORLD: string` (absolute path of `packages/e2e/world`) and `export function useFixtureServer(options?: StartServerOptions)` = `useServer({ worldDir: FIXTURE_WORLD, ...options })`.
- Produces the fixture world. Later tasks rely on these ids:

| Kind | Id | Where | Properties |
|---|---|---|---|
| room | `town-square` | region `testland` | bright; exits north → `armory`, east → `arena`, up → `parlor` |
| room | `armory` | | exit south → `town-square` |
| room | `arena` | | exit west → `town-square` |
| room | `parlor` | | exit down → `town-square` |
| item | `brass-key` | `armory` | takeable, not equippable, not usable |
| item | `iron-sword` | `armory` | equippable, slot `weapon`, `attackBonus` 2, `damage` `"1d6"` |
| item | `stone-anvil` | `armory` | fixed (cannot be taken) |
| item | `oak-stick`, `flint-shard` | `town-square` | takeable; recipe ingredients |
| item | `flint-axe` | nowhere | recipe result of `oak-stick` + `flint-shard` |
| npc | `sage` | `parlor` | dialogue tree: `start` with two responses leading to nodes `lore` and `farewell`; no combat |
| npc | `training-dummy` | `arena` | combat: hp 6, ac 8, attack bonus 0, damage `"1d1"`; a `start` dialogue node is optional |

The room `town-square` must exist: the server hard-codes it as the guest start and respawn room.

- [ ] **Step 1: Create the branch** — `git switch -c harness/protocol-suite`
- [ ] **Step 2: Build the fixture world** following the three creation skills. Keep prose to one sentence per room.
- [ ] **Step 3: Run world invariants on it.** In `packages/server/tests/world-integrity.test.ts`, move the checks that hold for any world (bidirectional exits, every referenced item/NPC/room exists, recipe references resolve, frontmatter id matches container id) into `function describeWorldInvariants(label: string, load: () => WorldMap): void`, and call it for the production world and for `loadWorld(<repo>/packages/e2e/world)`. Checks that assert production counts or named production content stay production-only.

Run: `cd packages/server && npx vitest run tests/world-integrity.test.ts`
Expected: PASS for both worlds. A failure on the fixture world is a fixture bug; fix the fixture.

- [ ] **Step 4: Scaffold the package and write the first test file**

```ts
// protocol/connect.test.ts
const ctx = useFixtureServer();

it("greets a guest and shows the starting room", async () => {
  const s = await ctx.server.connect();
  expect(s.messages.map((m) => m.type)).toEqual(["system", "room", "system"]);
  expect(s.messages[0].muddown).toMatch(/:::system\{type="welcome"\}/);
  expect(s.messages[1].muddown).toContain('id="town-square"');
});
it("marks the end of the connect burst with ready and an empty inventory state", async () => {
  const s = await ctx.server.connect();
  expect(s.messages[2]).toMatchObject({ type: "system", muddown: "", meta: { ready: true } });
  expect(s.messages[2].meta?.inventoryState).toEqual({ items: [], equipped: { weapon: null, armor: null, accessory: null } });
});
it("acknowledges a command with its id", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("look");
  const ack = r.envelopes.at(-1);
  expect(ack).toMatchObject({ type: "system", muddown: "", meta: { commandDone: true } });
  expect(typeof ack?.meta?.commandId).toBe("string");
});
it("gives a guest a deterministic name under a fixed seed", async () => {
  const s = await ctx.server.connect();
  // run once, read the name from the welcome, pin it here as an exact string
});
```

- [ ] **Step 5: Run** — `npm install && npx turbo run test:e2e` → PASS. Then pin the seeded guest name.
- [ ] **Step 6: Add the turbo task, root script and CI job; run `npx turbo run build test test:e2e`** → all pass.
- [ ] **Step 7: Commit** — `git commit -s -m "test(e2e): fixture world, protocol suite scaffold, CI job"`

### Task 11: World interaction

**Files:**
- Create: `packages/e2e/protocol/movement.test.ts`, `look.test.ts`, `items.test.ts`, `equipment.test.ts`, `recipes.test.ts`, `help.test.ts`

**Interfaces:**
- Consumes: `useFixtureServer`, the fixture ids in Task 10.

**Method for every characterization test in Tasks 11–13:** write the test with the structural assertions listed, run it, then replace loose checks with the exact observed text wherever that text is stable (no ids, timestamps or guest names in it). Read the command's handler in `packages/server/src/index.ts` first so the command syntax is right. Each test opens its own session; a test that changes world state (takes an item, kills an NPC) lives in a file whose other tests do not depend on that state, or starts its own server with `startServer({ worldDir: FIXTURE_WORLD })`.

- [ ] **Step 1: `movement.test.ts`**
  - `"go <direction> moves and shows the new room"` — `go north` → one `room` envelope with `id="armory"`.
  - `"a bare direction and its short alias both move"` — `north`, then from a fresh session `n`.
  - `"an exit that does not exist is refused"` — `go west` from `town-square` → a `system` notification, and a following `look` still shows `town-square`.
  - `"every fixture exit can be walked back"` — for each room and exit in the table, go and return, asserting the room ids.
- [ ] **Step 2: `look.test.ts`** — `look` shows the current room with its Exits and Items sections listing the fixture items as `item:` links; `examine` (use the server's actual verb) on `brass-key`, on `sage`, and on something absent.
- [ ] **Step 3: `items.test.ts`** — take `brass-key`: reply envelope, then a `meta.inventoryState` envelope listing it (`{ id: "brass-key", equippable: false, usable: false }`), and `look` no longer lists it; `inventory` lists it; drop it and `look` lists it again; taking `stone-anvil` is refused; taking something absent is refused.
- [ ] **Step 4: `equipment.test.ts`** — take and equip `iron-sword`: `inventoryState.equipped.weapon` is `{ id: "iron-sword", name: <its name> }`; unequip returns it to `items`; equipping `brass-key` is refused.
- [ ] **Step 5: `recipes.test.ts`** — with both ingredients, the combine command yields `flint-axe` in `inventoryState.items` and removes both ingredients; with one ingredient it is refused.
- [ ] **Step 6: `help.test.ts`** — `help` → a `system` block `type="help"` containing a commands table; `help <one command>`; an unknown command → notification containing ``Unknown command: `xyzzy` ``.
- [ ] **Step 7: Run** — `npx turbo run test:e2e` → PASS, with no `it.skip` and no `it.only` in the tree (`grep -rn "it\.skip\|it\.only\|describe\.skip" packages/e2e` prints nothing).
- [ ] **Step 8: Commit** — `git commit -s -m "test(e2e): movement, look, items, equipment, recipes, help"`

### Task 12: Combat, dialogue, multiplayer

**Files:**
- Create: `packages/e2e/protocol/combat.test.ts`, `talk.test.ts`, `multiplayer.test.ts`

- [ ] **Step 1: `combat.test.ts`** (own server per test via `startServer({ worldDir: FIXTURE_WORLD, seed: 1 })`, stopped in `finally`)
  - `"a seeded fight with the training dummy runs to the dummy's defeat"` — go east, attack `training-dummy` (repeat the attack command if combat is one round per command; read the handler) until a `combat` envelope reports defeat. Assert every combat envelope is `type: "combat"` with a `:::combat` block, the number of rounds, and the final hp — all pinned from the first run. Assert the player's hp never reached 0.
  - `"the same seed replays the same fight"` — run the fight on two fresh servers with seed 1; the sequence of `combat` muddown strings is identical.
  - `"a different seed gives a different fight"` — seed 2 differs from seed 1 in at least one combat envelope.
  - `"a defeated NPC is gone from the room"` — `look` after the fight does not list it.
  - `"attacking something absent is refused"` — notification containing "no one called".
- [ ] **Step 2: `talk.test.ts`** — talking to `sage` yields a `dialogue` envelope with `npc="sage"` and the start node's text and its two responses as links; choosing each response (use the link's command) reaches `lore` and `farewell`; talking to someone absent is refused.
- [ ] **Step 3: `multiplayer.test.ts`**
  - `"a second player's arrival is announced to the first"` — a waits in `armory`; b walks in; `a.waitFor` sees an envelope naming b.
  - `"say reaches others in the room and not the next room"` — a and b in `town-square`, c in `armory`; a says "hello"; b's `waitFor` matches; then c runs `look` and none of c's `messages` contains "hello".
  - `"a departure is announced"`; `"look lists the other player"` (a `player:` link).
- [ ] **Step 4: Run** — `npx turbo run test:e2e` → PASS.
- [ ] **Step 5: Commit** — `git commit -s -m "test(e2e): combat, dialogue, multiplayer"`

### Task 13: Characters, connection lifecycle, endpoints, live world

**Files:**
- Create: `packages/e2e/protocol/characters.test.ts`, `lifecycle.test.ts`, `rate-limit.test.ts`, `endpoints.test.ts`, `live-world.test.ts`

- [ ] **Step 1: `characters.test.ts`** (`useFixtureServer({ auth: true })`)
  - `"a seeded character connects under its own name with its saved inventory"` — seed with `inventory: ["brass-key"]`, `currentRoom: "armory"`; the connect burst shows `armory` and an `inventoryState` listing `brass-key`.
  - `"state survives a server restart"` — move, take an item, `restart()`, reconnect: room and inventory match.
  - `"a second connection for the same character displaces the first"` — the first session receives the "claimed by another connection" notification and closes with code 4002.
- [ ] **Step 2: `lifecycle.test.ts`**
  - `"quit says farewell and closes with 4001 without an ack"` — `closed: true`, `closeCode === 4001`, no envelope with `commandDone`.
  - `"a command with no usable id is handled but not acknowledged"` (Review Focus 4) — open a raw `ws` to `ctx.server.wsUrl`, wait for `ready`, send `{ v: 1, type: "command", timestamp, command: "look" }` and then a normal command with id `"probe"`; collect until the `probe` ack; exactly one `room` envelope arrived before it and exactly one ack. Repeat with `id: ""`, `id: 7`, and a 129-character id. `afterEach` proves stderr stayed empty.
  - `"invalid JSON gets a notification and no ack"` — the server logs a warning for this: declare `ctx.server.expectError(/Invalid JSON/)` first.
- [ ] **Step 3: `rate-limit.test.ts`** (`useFixtureServer({ rateLimit: { burst: 2, refill: 1 } })`) — declare `expectError(/\[rate-limit\]/)`; send five `look` commands without awaiting each; exactly two acks arrive (collect by `waitFor` on `commandDone` twice, then `waitFor` the "too quickly" notification); no third ack is in `messages` after the notification.
- [ ] **Step 4: `endpoints.test.ts`** — `/health` is `{ status: "ok", players: <n> }` and counts a connected session; `/stats` returns the fixture counts (4 rooms, 6 items, 2 NPCs — pin the exact payload keys from the first run); an unknown path is 404; a `/feed` connection is closed with code 1003 when it sends a frame (declare `expectError(/\[feed\] read-only violation/)`).
- [ ] **Step 5: `live-world.test.ts`** (`useServer()` — the production world)
  - `"the production world boots with no stderr"`.
  - `"every exit of every room can be walked and walked back"` — walk the world through the game (the server package does not export its world loader): breadth-first from `town-square`, parsing `go:` links from each `room` envelope's Exits section with `extractLinks` from `@muddown/parser`; for each exit, go and return and assert the ids. Assert the number of rooms reached equals the number of `.md` room files under `packages/server/world` (count them with `readdirSync` at test time, excluding `items/`, `npcs/`).
- [ ] **Step 6: Run** — `npx turbo run test:e2e` → PASS. Record the suite's wall-clock time in your report.
- [ ] **Step 7: Commit** — `git commit -s -m "test(e2e): characters, lifecycle, rate limit, endpoints, live world"`

### Task 14: Skill and documentation

**Files:**
- Create: `.github/skills/e2e-harness/SKILL.md`; symlink `.claude/skills/e2e-harness/SKILL.md` → `../../../.github/skills/e2e-harness/SKILL.md`
- Modify: `AGENTS.md` (architecture table, dependency graph, Build & Test Commands, Testing, Skills table), `.github/skills/testing/SKILL.md`, `PROJECT_PLAN.md`

- [ ] **Step 1: Write the skill.** Frontmatter `name: e2e-harness`; `description` starts with "Use when" and lists triggers only (writing or running end-to-end tests, needing a private server, a test failing on stderr, playing the game from the command line). Body, in this order:
  1. When to write an e2e test versus a unit test in `helpers.ts`.
  2. Running: `npx turbo run test:e2e`; one file with `cd packages/e2e && npx vitest run protocol/<file>`.
  3. Writing a test: `useFixtureServer`, `connect`, `command`, `waitFor`, `seedCharacter`, `expectError`, with one complete example copied from `protocol/items.test.ts`.
  4. Playing by hand: `muddown-harness serve`, `muddown-harness play`, and pointing `@muddown/mcp` at `mcpEnv`.
  5. The rules, verbatim from the spec's "Rules the skill states".
  6. The fixture world table from Task 10, and when to extend it (a new mechanic needs a new entity) versus use the live world (never, outside `live-world.test.ts`).
  7. Common mistakes table: awaiting broadcasts with `command` instead of `waitFor`; asserting on guest names without a seed; more than 5 ticket connects per character per minute; adding a sleep.
- [ ] **Step 2: Update AGENTS.md** — rows for `packages/harness` ("End-to-end test harness — private server launcher, ack-driven session, stderr watch, `muddown-harness` CLI") and `packages/e2e` ("End-to-end suites — protocol tests on a fixture world"); dependency graph entries `harness` → `server`, `parser`, `shared` and `e2e` → `harness`; the `test:e2e` command; one sentence in Testing pointing to the skill; the Skills table row.
- [ ] **Step 3: Point the `testing` skill at `e2e-harness`** in one sentence where it describes what belongs in unit tests.
- [ ] **Step 4: Add a "Software Factory" section to `PROJECT_PLAN.md`** after "Agent Development Kit Adoption": two checklists, "Phase 1 — Test harness" (server seams, harness, protocol suite checked; browser suite unchecked until Task 17) and "Phase 2 — Agent harness (planner / generator / evaluator)" with a single unchecked item linking to the spec's Non-goals.
- [ ] **Step 5: Verify** — `ls -l .claude/skills/e2e-harness/SKILL.md` resolves; `npx turbo run build test test:e2e` passes.
- [ ] **Step 6: Commit** — `git commit -s -m "docs: e2e-harness skill and agent instructions"`

---

## Layer 4 — Browser suite (branch `harness/browser-suite`)

### Task 15: Website server-address override

**Files:**
- Create: `apps/website/src/lib/api-base.ts`
- Modify: `apps/website/src/pages/play.astro:130`, `login.astro:53`, `games.astro:108`, `apps/website/src/layouts/Base.astro:114`
- Test: `apps/website/tests/api-base.test.ts`

**Interfaces:**
- Produces:

```ts
export interface ApiBaseInputs {
  override: unknown;                       // window.__MUDDOWN_API_BASE__
  publicApiBase: string | undefined;       // import.meta.env.PUBLIC_API_BASE
  location: { protocol: string; hostname: string; port: string; origin: string };
}
/** Order: a non-empty string override; then publicApiBase; then port 3300 on the page's host when the page has a port; then the page's origin. */
export function resolveApiBase(inputs: ApiBaseInputs): string;
/** Reads the three inputs from the browser. */
export function getApiBase(): string;
```

- [ ] **Step 1: Create the branch** — `git switch -c harness/browser-suite`
- [ ] **Step 2: Write the failing test**

```ts
const loc = { protocol: "http:", hostname: "localhost", port: "4321", origin: "http://localhost:4321" };
it("prefers a string override", () =>
  expect(resolveApiBase({ override: "http://localhost:5555", publicApiBase: "https://api.example", location: loc })).toBe("http://localhost:5555"));
it.each([undefined, "", 5, null, {}])("ignores a non-string or empty override (%s)", (override) =>
  expect(resolveApiBase({ override, publicApiBase: "https://api.example", location: loc })).toBe("https://api.example"));
it("falls back to port 3300 on the page's host when the page has a port", () =>
  expect(resolveApiBase({ override: undefined, publicApiBase: undefined, location: loc })).toBe("http://localhost:3300"));
it("falls back to the page's origin when it has no port", () =>
  expect(resolveApiBase({ override: undefined, publicApiBase: "", location: { protocol: "https:", hostname: "muddown.com", port: "", origin: "https://muddown.com" } })).toBe("https://muddown.com"));
```

- [ ] **Step 3: Run to verify failure, implement, run to verify pass.** `cd apps/website && npx vitest run tests/api-base.test.ts`
- [ ] **Step 4: Replace the four copies** with `const API_BASE = getApiBase();` and an import of it. If one of the four `<script>` tags is `is:inline` (Astro does not bundle those, so it cannot import), leave that script's expression in place and prefix it with the same override check written inline; say so in your report.
- [ ] **Step 5: Verify** — `npx turbo run build test --filter=@muddown/website` passes; `grep -rn "hostname}:3300" apps/website/src` shows only `api-base.ts` (plus any `is:inline` script from Step 4).
- [ ] **Step 6: Commit** — `git commit -s -m "feat(website): runtime override for the game server address"`

### Task 16: Static site server, Playwright scaffold, guest play

**Files:**
- Create: `packages/harness/src/static-site.ts`; test `packages/harness/tests/static-site.test.ts`
- Create: `packages/e2e/playwright.config.ts`, `browser/global-setup.ts`, `browser/fixtures.ts`, `browser/guest.spec.ts`
- Modify: `packages/e2e/package.json`, `turbo.json`, root `package.json`, `.gitignore`

**Interfaces:**
- Produces in `@muddown/harness`: `startStaticSite(dir: string): Promise<{ origin: string; stop(): Promise<void> }>` — `node:http` on port 0, host `localhost`; serves files under `dir` with correct content types for `.html .js .css .json .svg .png .ico .woff2 .webmanifest`; a path without an extension serves `<path>/index.html`; anything else missing is 404; a path that resolves outside `dir` is 404.
- Produces: `@muddown/e2e` devDependencies `@playwright/test` and `@muddown/website` (`*`); script `test:browser: playwright test`; turbo task `"test:browser": { "dependsOn": ["^build"] }`; root script `"test:browser": "turbo run test:browser"`.
- Produces `playwright.config.ts`: `testDir: "browser"`, one project `chromium`, `fullyParallel: false`, `retries: 0`, `use: { trace: "retain-on-failure" }`, `globalSetup: "./browser/global-setup.ts"`.
- `global-setup.ts` starts `startStaticSite(<repo>/apps/website/dist)`, sets `process.env.E2E_SITE_ORIGIN`, and returns a teardown that stops it. It throws a `HarnessError` naming `npx turbo run build --filter=@muddown/website` when `dist/play/index.html` is missing.
- Produces in `browser/fixtures.ts`:

```ts
/** Call at the top of a spec file: one game server per file, started with websiteOrigin = E2E_SITE_ORIGIN. */
export function useBrowserServer(options?: StartServerOptions): { readonly server: TestServer };
/** `test` extended so that `page` (a) sets window.__MUDDOWN_API_BASE__ to the file's server before any script runs,
 *  (b) records page problems, and (c) fails the test in teardown if any are undeclared. */
export const test: typeof base;   // plus a fixture `expectPageError(pattern: RegExp): void`
export { expect } from "@playwright/test";
```

  Page problems: every `pageerror` (never declarable); every console message of type `error`; every response with status ≥ 400; every `requestfailed`. Built-in exemption: a 401 from `GET <server>/auth/me`, and the console error Chromium prints for that same URL. `useBrowserServer`'s after-each also asserts `server.takeProblems()` is empty.

- [ ] **Step 1: Static site tests first** — names: `"serves index.html for a directory path"`, `"serves a file with its content type"`, `"returns 404 for a missing file"`, `"returns 404 for a path escaping the root"` (`/../package.json` and an encoded `%2e%2e`), `"listens on a free port"`. Fail, implement, pass, commit `feat(harness): static site server`.
- [ ] **Step 2: Install the browser** — `npm install && npx playwright install chromium` (inside `packages/e2e`).
- [ ] **Step 3: Write `guest.spec.ts`** using `useBrowserServer({ worldDir: FIXTURE_WORLD })`

```ts
test("a guest reaches the starting room", async ({ page }) => {
  await page.goto(process.env.E2E_SITE_ORIGIN + "/play");
  await expect(page.locator("#game-output")).toContainText("Welcome to Northkeep");
  await expect(page.locator('#game-output [aria-label="Room description"]').last()).toBeVisible();
});
test("clicking an exit link moves the player")          // click the link whose href/data command is go:north; a new room block names the armory
test("typing a command and pressing Enter sends it")     // fill the command input with "inventory", Enter; "Your inventory is empty"
test("the up arrow recalls the previous command")        // after "inventory", ArrowUp → the input's value is "inventory"
test("the inventory panel updates after taking an item") // go north, take brass-key; the panel list contains the key's name
test("the page never contacts port 3300")                // page.on("request") collects urls; none contains ":3300"
```

Find the command input and link selectors by reading `play.astro`; prefer role and label locators.

- [ ] **Step 4: Run** — `npx turbo run test:browser` → PASS. If the guest page shows a login prompt instead of connecting, the server was started with `auth: true`; guests need it off.
- [ ] **Step 5: Add `test-results/` and `playwright-report/` to `.gitignore`; commit** — `git commit -s -m "test(e2e): Playwright scaffold and guest play"`

### Task 17: ARIA roles, logged-in flow, CI, licenses, features

**Files:**
- Create: `packages/e2e/browser/aria.spec.ts`, `browser/character.spec.ts`
- Modify: `.github/workflows/ci.yml`, `apps/website/src/pages/licenses.astro`, `apps/website/src/pages/features.astro:81`, `AGENTS.md`, `.github/skills/e2e-harness/SKILL.md`, `PROJECT_PLAN.md`

- [ ] **Step 1: `aria.spec.ts`** — pins what the page does today (owner decision 1 in the spec). The issue from Task 18 Step 2 must exist first; if it does not, do that step now (it is owner-gated).
  - `#game-output` has `role="log"` and `aria-live="polite"`.
  - a room block has `role="group"` and `aria-label="Room description"`; a system block (`help`) `aria-label="System message"`; a dialogue block (talk to `sage`) `aria-label="NPC dialogue"`; a combat block (attack `training-dummy`) `aria-label="Combat update"`.
  - no element inside `#game-output` has `role` `main`, `alert` or `log`.
  - Put the issue number from Task 18 Step 2 in a comment above the file's `describe`: "Spec §8 and AGENTS.md list different roles; see #<n>."
- [ ] **Step 2: `character.spec.ts`** (`useBrowserServer({ worldDir: FIXTURE_WORLD, auth: true })`) — seed a character; `context.addCookies([{ name: "muddown_session", value: hero.sessionToken, url: server.httpUrl }])`; open `/play`; the game output greets the character by name. Read `play.astro:160-345` for the flow (`/auth/me` → `/auth/characters` → `/auth/ws-ticket`); if the page needs a click to pick the active character, the test makes it.
- [ ] **Step 3: Run** — `npx turbo run test:browser` → PASS.
- [ ] **Step 4: CI job `browser`** in `ci.yml`: the shared setup steps; restore/save a cache of `~/.cache/ms-playwright` keyed on the `@playwright/test` version from `package-lock.json`; `npx playwright install --with-deps chromium` (in `packages/e2e`); `npx turbo run test:browser`; on failure upload `packages/e2e/test-results` as an artifact. Use the current major versions of the cache and upload actions.
- [ ] **Step 5: Licenses page** — add a row for `@playwright/test` (Apache-2.0) in the section where dev tooling such as vitest is listed.
- [ ] **Step 6: Features page** — recount: run `npx turbo run test test:e2e --force` and sum the per-package "Tests N passed" lines; add the Playwright count from `npx turbo run test:browser`. Update the number at `features.astro:81` and add "harness" and "end-to-end" to the package list in that sentence.
- [ ] **Step 7: Docs** — in AGENTS.md extend the `packages/e2e` row with "and Playwright browser tests on `/play`", and add the `test:browser` command (leave the Accessibility section alone; the issue from Task 18 Step 2 owns that question); add a "Browser tests" section to the skill (running, `useBrowserServer`, `expectPageError`, the one built-in exemption); tick the browser-suite box in `PROJECT_PLAN.md`.

- [ ] **Step 8: Verify the whole stack** — `npx turbo run build test test:e2e test:browser` → all pass.
- [ ] **Step 9: Commit** — `git commit -s -m "test(e2e): ARIA pins, logged-in flow, browser CI job"`

---

### Task 18: Prerequisites and shipping (owner-gated)

Every step here that pushes, opens, or closes something on GitHub needs the owner's go-ahead in the conversation at that moment. Do not merge anything.

- [ ] **Step 1: Land the `stacked-prs` skill** (can be done any time before Step 4). It exists only as uncommitted files in the main checkout at `/Users/mconley/GitHub/MUDdown` on branch `deps/security-remediation`: `.github/skills/stacked-prs/SKILL.md`, the symlink `.claude/skills/stacked-prs/SKILL.md`, and one row in `AGENTS.md`'s Skills table. Ask the owner whether to (a) have them commit it from the main checkout, or (b) recreate it here on a branch `docs/stacked-prs-skill` cut from `origin/main` (copy the file, recreate the symlink and the row), push to `fork`, and open a pull request against `main`. With (b), tell the owner the main checkout still holds the uncommitted copies.
- [ ] **Step 2: Open the ARIA issue** on `MUDdown/MUDdown` — title `Reconcile spec §8 ARIA role mapping with the web client`. Body: what spec §8 and AGENTS.md say; what `play.astro:372-393` does and the reason given in its comment; the question to settle (change the spec and AGENTS.md, or change the page); a note that `packages/e2e/browser/aria.spec.ts` pins current behavior. Search existing issues first. Needed before Task 17 Step 1.
- [ ] **Step 3: Final review** — run `superpowers:requesting-code-review` over `main..harness/browser-suite`, one layer at a time.
- [ ] **Step 4: Open the stack** following the `stacked-prs` skill, Workflow B (branches already exist): `gh extension install github/gh-stack` if missing; `gh stack init harness/server-seams harness/core harness/protocol-suite harness/browser-suite`; rebase onto current `main`; push the four branches to `origin`; `gh stack link --remote origin` bottom to top. Pull-request titles are the four in the spec's "How it ships"; bodies summarize the layer and link the spec. If `gh stack` exits 9, stop and tell the owner stacked pull requests are not enabled on the repository.
- [ ] **Step 5: Check CI ran on all four pull requests**, including the `e2e` and `browser` jobs on the layers that add them. If the upper layers got no runs, report it; the spec's fallback is to widen the workflow triggers in the bottom layer.
- [ ] **Step 6: After the whole stack merges**, run the `wiki-sync` subagent on the merged diff and report which wiki pages need updates.
