# End-to-End Test Harness — Design

**Date:** 2026-12-05
**Status:** approved by the owner, 2026-12-05
**Scope:** phase 1 of the MUDdown software factory. Phase 2 (the planner / generator / evaluator agent harness) gets its own design and depends on this one.

## Intent

MUDdown is going to be worked on by long-running agents in the style of Anthropic's ["Harness design for long-running apps"](https://www.anthropic.com/research/harness-design-long-running-apps): a generator builds, and a separate skeptical evaluator judges the work by using the running app the way a player would. That evaluator needs something to stand on. Today there is nothing: every one of the ~67 test files is a unit test of a pure helper. No test starts the game server, so the 2,268 lines of `packages/server/src/index.ts` (connections, command dispatch, combat, persistence) and the 1,137 lines of `apps/website/src/pages/play.astro` are never exercised as a running game.

This design adds the missing layer: a harness that gives every test file, and every agent, its own private MUDdown server, plus a first suite that plays the game over the wire and in a real browser. It follows the pattern already proven in the StickMUD repo (private server per test worker, a session client that plays the game, new log errors fail the test that caused them), translated to TypeScript, WebSockets and Playwright.

## Goals

1. A test can start a private game server (own port, own temp database, deterministic dice) in under a second and throw it away afterwards.
2. A test can play as one or more players — guest or logged-in character — with `send a command, get exactly the replies to that command`, with no sleeps.
3. Every envelope the server sends during a test is checked against the wire format, automatically.
4. Any unexpected server error (stderr output, crash, non-zero exit) fails the test file it happened in, and names the test that was running where it can.
5. A browser suite drives the real `/play` page against a private server and pins the ARIA roles the page applies (see "ARIA roles" under Layer 4).
6. An agent can start a private server from the command line and play it, without writing a test.
7. A first characterization suite pins current behavior across the main command families.
8. Both suites run in CI on every pull request.

## Non-goals

- The agent harness itself (planner, generator, evaluator, feature list, sprint contracts). Phase 2.
- Refactoring `index.ts` into an importable factory. Worth doing later, once this suite exists to protect it.
- Testing the telnet bridge, Discord bridge, mobile, desktop or terminal clients end to end.
- LLM-backed behavior. Tests run with no provider configured, so NPCs use static dialogue trees.
- Real OAuth round trips with a provider.
- Load or performance testing.
- An accessibility audit beyond pinning roles (axe-core can come later).
- Changing `packages/client`.

## Anti-goals

These would make the harness a failure even if it technically works:

- A test that passes because of a sleep, a retry, a skipped case or a loosened assertion.
- Anything that touches the developer's real `muddown.sqlite`, port 3300, or the network.
- A test-only backdoor in authentication.
- Two agents in two worktrees colliding on a port, a file or a server.
- A suite slow enough that people stop running it.

## Constraints

- Project conventions: TypeScript strict, ES2022, `.js` import extensions, `node:` prefixes, vitest for unit tests, no `as` where a type guard works.
- All server output must stay spec-compliant; a wire-protocol change must update `packages/spec/SPECIFICATION.md` and `packages/shared`.
- Commits carry DCO sign-off and no AI attribution.
- Ships as a stack of pull requests per the `stacked-prs` skill, with stack branches on `origin`. That skill is currently uncommitted on another branch (see Owner decisions).
- New dependencies get a row on the licenses page; new tests update the count on the features page.

## What research found

Measured or read in the worktree on 2026-12-05, and checked by an independent review against the code:

- The built server boots as a child process with `PORT=<n> MUDDOWN_DB=<temp file>` and answers `/health` in **0.39 s**; `SIGTERM` exits 0.
- With no OAuth provider configured, every connection is a guest. With no LLM key, dialogue is static. No test needs outside services.
- In a guest session running `look`, `go north`, `inventory`, `help`, an unknown command and a bad `attack`, the server wrote **nothing to stderr** after startup.
- `index.ts` starts listening on import and exports nothing, so it cannot be imported by a test.
- `PORT=0` is not honored (`Number(process.env.PORT) || 3300`).
- Dice use `Math.random` directly (`helpers.ts`, three places in `index.ts`).
- **The wire protocol has no way to tell which messages answer which command, or when the answer is complete.** One command can produce several envelopes (`go north` produced a `room` and then a `dialogue`). `packages/mcp/src/bridge.ts` works around this by resolving on the first message and carries a `TODO: add correlation via meta.command_id once the server supports it`.
- The connect burst is: welcome, room, then an empty-`muddown` system envelope carrying `meta.inventoryState`.
- `MUDdownConnection` (`packages/client`) drops every envelope with an empty `muddown` before its `onMessage` callback, diverts hint blocks, and does not return the id of a command it sends. All six clients go through it. The raw consumers of the wire are `packages/mcp/src/bridge.ts` and `packages/server/src/compliance.ts`.
- A logged-in connection needs a single-use ticket from `GET /auth/ws-ticket`, which needs a `muddown_session` cookie (or Bearer token) for a session row with an active character. That route returns 404 with no provider configured and 401 with placeholder credentials and no session.
- Sessions and characters are read fresh from SQLite (WAL mode) on each request, so seeding from a second process is safe.
- With placeholder OAuth credentials set, the boot-time "no providers" notice is not printed; a `..._CALLBACK_URL not set` notice is, unless a callback URL is also set.
- The rate limiter runs before a frame is parsed and drops over-limit frames silently, with one notice per 5 seconds.
- `quit` closes the socket inside the dispatcher.
- `talk`, `hint` and `lore` are awaited inside the command handler; `look` and `go` start their LLM narrative without awaiting it.
- `packages/server/src/world.ts` always loads `packages/server/world`; there is no override.
- Four places compute the server address the same way, at build time (`PUBLIC_API_BASE`) or falling back to port 3300: `play.astro`, `login.astro`, `games.astro` and `layouts/Base.astro` (which wraps `/play` and fetches `/auth/me`).
- The server allows cross-origin requests only from `WEBSITE_ORIGIN` (default `http://localhost:4321`) and writes `CORS: rejected origin ...` to stderr otherwise.
- **`/play` does not apply the roles spec §8 and AGENTS.md list.** It gives each block `role="group"` with a label ("Room description", "System message", "Combat update", "NPC dialogue") inside a single `#game-output` with `role="log" aria-live="polite"`. A comment in `play.astro` says this is deliberate, to avoid nested live regions and landmark violations. AGENTS.md says the web client applies `main` / `alert` / `log` / `group`.
- `packages/mcp` already lets an agent play as a guest through MCP tools, given a server URL.
- `ci.yml` and `dco.yml` trigger on pull requests whose base is `main`.

## Approaches considered

**How the server under test runs**

| Approach | Trade-off | Verdict |
|---|---|---|
| **Child process per test file** | Runs the real built server exactly as production does, including startup and shutdown. Needs small server seams. Cannot inject objects in-process, so logged-in characters are seeded through the database. | **Chosen** |
| Refactor `index.ts` into `createGameServer()` and run in-process | Fast, injectable. But restructures 2,268 untested lines with no safety net, which is the opposite order from safe. | Later, protected by this suite |
| Stub server | Fast, tests nothing real. | Rejected |

**How a test knows a command's replies are complete**

| Approach | Trade-off | Verdict |
|---|---|---|
| **Server acknowledges each command** | Small, backward-compatible protocol addition. Deterministic. Also fixes the MCP bridge's TODO. Touches the spec. | **Chosen** |
| Wait for a quiet period | No server change. Slow and flaky under load; it is a sleep by another name. | Rejected (anti-goal) |
| Match replies by content | Each test knows what to wait for. Cannot detect extra or missing envelopes. | Kept only as `waitFor` for output that arrives later |

**How the browser page finds the private server**

| Approach | Trade-off | Verdict |
|---|---|---|
| **Runtime override read by the website** | A small product change; the test sets it before the page loads. Any port, parallel-safe. | **Chosen** |
| Build the site against a fixed e2e port | No product change. Two agents on one machine collide on the port. | Rejected (anti-goal) |
| Intercept and redirect requests in Playwright | No product change. WebSocket redirection is awkward and the test no longer runs the page's own connection code. | Rejected |

**Which world the tests play in**

| Approach | Trade-off | Verdict |
|---|---|---|
| **A small fixture world for mechanics, plus one smoke file on the live world** | Mechanics tests stay green when content changes, which matters once agents author content. Needs one more server seam. | **Chosen** |
| Live world only | No seam. Every content pull request can break combat, recipe and dialogue tests. | Rejected |

The owner chose "one design, shipped as a stack" over "protocol only now". The four choices above were delegated; they are my calls.

## Design

### Layer 1 — Server seams (`packages/server`, `packages/shared`, `packages/spec`)

Five small changes, each useful outside tests or inert in production.

1. **Ephemeral port.** `PORT=0` binds to a free port. The existing startup line reports the port actually bound (`server.address()`), and the harness reads it from stdout. Unset or invalid `PORT` still means 3300.
2. **Seeded dice.** `MUDDOWN_SEED=<integer>` makes every random choice in the server (dice, guest name suffix, static hint choice, flee direction) come from one seeded generator. Unset means `Math.random`, as today. The server logs one line at startup when a seed is active.
3. **Command acknowledgement.** When the server's handler for a client `command` message returns, the server sends one envelope to that client: `type: "system"`, `muddown: ""`, `meta: { commandId: <the client message's id>, commandDone: true }`. It comes after every envelope the handler sent. Exactly what it promises:
   - Work the handler awaits is covered. `talk`, `hint` and `lore` are acked after their reply, including when an LLM is configured.
   - Work the handler starts without awaiting is not covered. The LLM narrative that follows `look` and `go` can arrive after the ack, as can timer output and other players' actions.
   - Frames dropped by the rate limiter are **not** acked. The limiter keeps dropping them before parsing, so the denial-of-service posture in spec §6.3.2 is unchanged.
   - A command that closes the connection (`quit`) is not acked; the close is the signal.
   - The last envelope of the connect burst (today the empty one carrying `meta.inventoryState`) also carries `meta.ready: true`, so a client knows the burst is complete.

   The spec documents `commandId`, `commandDone` and `ready`; `packages/shared` types them.
4. **World directory.** `MUDDOWN_WORLD_DIR=<path>` makes the server load its world from that directory. Unset means `packages/server/world`, as today.
5. **Database entry point.** `@muddown/server` gains a `./db` export so the harness can import `SqliteDatabase` without importing the package main, which would start a server.

### Layer 2 — The harness (`packages/harness`, private package `@muddown/harness`)

Depends on `@muddown/shared`, `@muddown/parser`, `ws`, and `@muddown/server` (for `./db` and the built entry point).

**Server launcher.** `startServer(options)` creates a temp directory, spawns the built server with `PORT=0`, `MUDDOWN_DB` inside the temp directory, a seed, a raised rate limit, an optional world directory, an optional `WEBSITE_ORIGIN`, and no provider or LLM variables inherited from the caller's environment. It resolves with `{ httpUrl, wsUrl, dbPath, stop() }` once the port line appears. `stop()` sends `SIGTERM`, waits for exit, and removes the temp directory. A server that exits on its own, or exits non-zero on stop, is an error.

**Session.** `server.connect(options?)` returns a session built directly on `ws`, as `packages/mcp/src/bridge.ts` is. It is not built on `MUDdownConnection`, which hides empty envelopes and command ids; the client library is exercised by the browser suite instead, and `packages/client` is not changed. `connect` resolves when the `ready` envelope arrives.

- `command(text)` sends the command and resolves with every envelope received up to and including its ack. If the connection closes first, it resolves with what arrived and says the connection closed. If neither happens before the timeout, it rejects.
- `waitFor(predicate, { timeout })` resolves with the first later envelope that matches; it rejects on timeout. This is the only way to wait for asynchronous output.
- `messages` exposes everything received, in order.
- `close()` disconnects.

Several sessions can be open on one server, for multi-player tests.

**Envelope checking.** Every envelope a session receives is validated as it arrives: `v`, `id`, `type`, `timestamp` and `muddown` are present and well-formed, and a non-empty `muddown` parses with `@muddown/parser`. A violation fails the test.

**Error watch.** The launcher records the server's stderr. Stderr reaches the harness on a pipe with no ordering relative to WebSocket traffic, so attribution has two levels:

- After each test, a hook fails that test if undeclared stderr has been read so far.
- After the server stops and its stderr is fully drained, the file fails if any undeclared stderr remains. This level is the guarantee; the first is best effort.

A test declares output it expects with `server.expectError(pattern)`. Boot output is handled by the launcher: it configures the server so that boot is silent where it can be (for example, setting a callback URL alongside placeholder credentials), exempts only the exact "no OAuth providers configured" notice, and treats any other stderr before the port line as a failed start. There is no allowlist file.

**Logged-in characters.** `server.seedCharacter({ name, characterClass, ... })` writes an account, a character and an auth session directly through `SqliteDatabase`, and returns a handle. `server.connect({ as: handle })` fetches a real ticket from `GET /auth/ws-ticket` using that session and connects with it. To make the server serve that route, the launcher sets placeholder credentials and a callback URL for one OAuth provider; no provider is ever contacted. Nothing in the auth code changes.

**Isolation.** One server per test file, started in `beforeAll` and stopped in `afterAll`, through a single helper. A test that needs a pristine world starts its own. Files run in parallel; nothing is shared between them.

**Command line.** The package exposes a `muddown-harness` binary:

- `serve` starts a private server, prints one JSON line (`httpUrl`, `wsUrl`, `dbPath`, `pid`, and the environment needed to point `@muddown/mcp` at it), and runs until interrupted.
- `play --url <wsUrl> <command>...` connects as a guest, runs the commands in one session, prints each command's reply envelopes as MUDdown, and exits.

Exit codes for the `muddown-harness` binary: `0` pass, `1` a test or command failed, `2` the harness itself failed (server would not start, build missing). The suites exit `0` when they pass and non-zero on any failure, a harness error included. Only `0` is a pass.

**Self-tests.** The harness has its own vitest suite proving the launcher, the ack-based `command`, the error watch (a deliberately provoked stderr line fails; a declared one passes) and envelope checking.

### Layer 3 — Protocol suite (`packages/e2e`, private package `@muddown/e2e`)

Vitest tests under `protocol/`, one file per area, each using the harness helper. They are characterization tests: they pin what the server does today.

**Fixture world.** `packages/e2e/world/` holds a small world built for tests, in the same format as the real one: a handful of rooms with exits, a takeable item, an equippable item, a fixed item, one recipe, one NPC with a dialogue tree, one NPC that fights. Mechanics tests run on it through `MUDDOWN_WORLD_DIR`, so content changes to the real world do not break them. The existing world-integrity checks are run against the fixture world too.

**Live-world smoke file.** One file runs on the real world: the server boots, a guest connects, and every exit of every room can be walked and walked back. It is the only e2e file a content change can break, and when it does the content is what is wrong.

Areas for the first suite (fixture world unless noted):

- connect as guest: welcome, starting room, `ready`, ack shape
- movement
- `look` and examining items and NPCs
- get, drop, inventory, and the `meta.inventoryState` payload
- equip and unequip
- combine recipes
- combat: one full fight with a fixed seed, including defeat of the NPC
- `talk` with static dialogue trees
- `help` and unknown commands
- rate limiting, with the limit lowered for that file: over-limit commands get no ack and the notice arrives
- two players in one room: arrival, `say`, departure
- a seeded character: connect with a ticket, change state, restart the server on the same database, state survives
- a second connection for the same character displaces the first
- `quit` closes the connection without an ack
- `/health`, `/stats`, and `/feed` being read-only

**Rule for behavior believed wrong:** pin it with `it.fails`, with the issue number in the test name. Do not fix product behavior inside this stack.

A new turbo task `test:e2e` (depends on `build`) runs the suite. `turbo run test` is unchanged and stays unit-only. CI gains a job that runs `test:e2e`.

### Layer 4 — Browser suite (`packages/e2e/browser`)

Playwright Test (`@playwright/test`, Chromium only).

- **Server address override.** All four places that compute the server address (`play.astro`, `login.astro`, `games.astro`, `layouts/Base.astro`) read a runtime override first: if `window.__MUDDOWN_API_BASE__` is set, it is the server address. The four copies become one shared function. Tests set the override with an init script, so no page ever contacts port 3300.
- The harness serves the built website (`apps/website/dist`) from a static server on an ephemeral port, one per run, started before any game server. Each game server is launched with `WEBSITE_ORIGIN` set to that origin so its CORS check passes. The game server is still one per test file.
- First cases: the page connects as a guest and the starting room renders; clicking an exit link moves; typing a command and pressing Enter works; command history recalls; the inventory panel updates after picking something up; a seeded logged-in character reaches the game through the character flow.
- **ARIA roles.** The suite pins what the page does today: each block has `role="group"` with its label, inside `#game-output` with `role="log" aria-live="polite"`. See Owner decisions.
- **Browser errors.** The server error watch applies here too. In the page, an uncaught exception always fails the test. A `console.error` call or a failed resource load fails the test unless the test declared it first, the same way `expectError` works. One exemption is built in: the `401` from `GET /auth/me` on a guest page load, matched on URL and status.
- CI runs it as its own job, with the browser download cached, and uploads Playwright traces on failure.

### Documentation

- A new `e2e-harness` skill: how to run the suites, write a test, use `serve` and `play`, and the rules below. Symlinked for Claude Code and listed in AGENTS.md.
- The `testing` skill and the AGENTS.md "Build & Test Commands" and "Testing" sections point to it.
- Features page test count, licenses page row for `@playwright/test`.
- Wiki impact is checked with the `wiki-sync` subagent after the whole stack merges.

### Rules the skill states

- Only exit code 0 is a pass.
- A failing test may not be made to pass by skipping it, retrying it, adding a sleep, loosening its assertion, or declaring its error as expected.
- Three attempts at fixing a failure, then stop and ask a person.
- Never run a suite against port 3300 or the real database.

## How it ships

A stack of four pull requests on `origin`, bottom to top, each reviewable alone:

1. `feat(server)`: the five seams, with spec and shared-type updates and unit tests.
2. `feat(harness)`: `packages/harness` and its self-tests.
3. `test(e2e)`: the fixture world, the protocol suite, the `test:e2e` task, the CI job, the skill and AGENTS.md updates.
4. `test(e2e)`: the browser suite, the website's server-address override, the CI browser job, licenses and features pages.

## Owner decisions (2026-12-05)

1. **ARIA roles.** The page deliberately uses `role="group"` with labels inside one `role="log"` region; spec §8 and AGENTS.md say `main` / `alert` / `log` / `group`. Decided: the browser suite pins today's roles, and an issue is opened to reconcile the spec and AGENTS.md with the implementation. No product or spec change in this stack.
2. **Landing the `stacked-prs` skill.** It is uncommitted on `deps/security-remediation` in the main checkout. Decided: it lands as its own small pull request through the fork before the stack is opened.

## Risks

- **The ack and raw wire consumers.** All six clients go through `MUDdownConnection`, which already drops empty envelopes, so none of their renderers sees the ack. The two raw consumers, `packages/mcp/src/bridge.ts` and `packages/server/src/compliance.ts`, must be checked: the MCP bridge resolves a pending command on the first message it sees and must not resolve on an ack.
- **Sending the ack from one place.** The ack is sent where the dispatcher's handler returns, not from each command branch of a 2,268-line file.
- **CI on the upper layers of the stack.** `ci.yml` and `dco.yml` filter on base `main`. GitHub's stacked-PR documentation says checks triggered for default-branch pull requests run for every pull request in a stack. This has not been verified here. If the first stack shows otherwise, widen the trigger in the bottom layer.
- **The fixture world drifts from the real format.** Mitigated by running world-integrity checks on it and by the live-world smoke file.
- **Predictable dice in production** if someone sets `MUDDOWN_SEED` on a live server. Mitigated by the startup log line and documentation; not otherwise prevented.

## Left to the builder

- The seeded generator's algorithm and how it is threaded through `helpers.ts`.
- File layout inside `packages/harness` and `packages/e2e`.
- Timeouts, and whether vitest's worker pool needs tuning.
- Whether the static site server is `astro preview` or a few lines of `node:http`.
- Exact test cases within each listed area, and the fixture world's contents beyond the list above.
- Whether `packages/mcp`'s bridge adopts the ack in this stack or in a follow-up, beyond not breaking on it.
