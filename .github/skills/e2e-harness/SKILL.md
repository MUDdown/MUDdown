---
name: e2e-harness
description: Use when writing or running end-to-end tests, needing a private game server, debugging a test that fails on server stderr, or playing the game from the command line.
---

# E2E Harness Skill

`packages/harness` launches a private server (own port, own temp database, never port 3300) and drives it over the real WebSocket protocol. `packages/e2e` holds the suites that use it.

## Unit test or e2e test

- Pure game logic (dice, formulas, parsing, formatting): a unit test against an exported function in `packages/server/src/helpers.ts`. See the `testing` skill.
- Behavior that crosses the wire (what a player sees after a command, what another player sees, connect and disconnect, rate limits, persistence across restart): an e2e test in `packages/e2e/protocol/`.
- If you can test it without a socket, do.

## Running

```bash
npx turbo run test:e2e                                      # all suites
cd packages/e2e && npx vitest run protocol/items.test.ts    # one file
```

The server must be built first; `turbo` does this through `dependsOn: ["^build"]`. When running vitest by hand, run `npx turbo run build --filter=@muddown/harness...` first.

## Writing a test

| Helper | Use |
|--------|-----|
| `useFixtureServer()` | Top of the file. One server per file, sessions closed and stderr checked after each test. |
| `ctx.server.connect({ as? })` | Open a session; a guest by default, or as a seeded character (`as` needs `useFixtureServer({ auth: true })`). Resolves after the `ready` envelope. |
| `session.command(text)` | Send and wait for the ack. Returns `{ envelopes, replies, text, closed }`. |
| `session.waitFor(predicate)` | Wait for an envelope you did not ask for (another player's broadcast). |
| `ctx.server.seedCharacter({ name, ... })` | Write a character straight into the database. Fields: `name`, `characterClass`, `currentRoom`, `inventory`, `equipped`, `hp`, `maxHp`, `xp`. Throws unless the server was started with `useFixtureServer({ auth: true })`, and throws on a name that is already seeded (case-insensitive, also across `restart()`). |
| `ctx.server.expectError(/pattern/)` | Declare a stderr line the test is meant to provoke, before provoking it. Any undeclared stderr line fails the test. Returns a promise that resolves when a matching line arrives (rejects if the server exits first); await it before the test ends. A declared pattern that never matches a line is itself a failure. |
| `startServer({ worldDir: FIXTURE_WORLD })` | From `@muddown/harness` (`FIXTURE_WORLD` from `./helpers.js`). A pristine server of the test's own, for a test that changes world state. Stop it in `finally`, as `recipes.test.ts` and `combat.test.ts` do. |

Example, copied from `packages/e2e/protocol/items.test.ts`:

```ts
import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

it("a fixed item cannot be taken", async () => {
  const s = await ctx.server.connect();
  await s.command("go north");
  const r = await s.command("take stone anvil");
  expect(r.replies.map((m) => m.type)).toEqual(["system"]);
  expect(r.text).toBe(":::system{type=\"notification\"}\nThe **Stone Anvil** can't be picked up.\n:::");
});
```

Each test connects its own session and leaves shared state as it found it.

## Browser tests

Playwright specs in `packages/e2e/browser/` drive the built website's `/play` page in Chromium against a private server.

```bash
npx turbo run test:browser                                  # builds the website, then runs the specs
cd packages/e2e && npx playwright install chromium          # once per machine; on Linux add --with-deps
```

- `useBrowserServer({ worldDir, auth? })` at the top of a spec file starts one server per file (`ctx.server.seedCharacter` works with `auth: true`). Import `test` and `expect` from `browser/fixtures.js`, not from `@playwright/test`.
- The `page` fixture stubs Google Fonts and fails the test on any page error, `console.error`, HTTP status >= 400 or failed request. After the test it closes the page, then fails on any server problem.
- The only built-in exemption is the guest-detection `401` on `/auth/me`.
- A guest must click "Play as Guest" and wait for the room block before typing. A seeded character with a session cookie skips the picker.
- No `waitForTimeout`, no retries.

## Playing by hand

```bash
npx muddown-harness serve [--seed <n>] [--world <dir>] [--auth]
npx muddown-harness play --url <wsUrl> "look" "go north"
npx muddown-harness stub --script links
```

`serve` prints one JSON line (`httpUrl`, `wsUrl`, `dbPath`, `pid`, `mcpEnv`) and runs until SIGINT or SIGTERM. `play` sends each command in order and prints the replies. To let an agent play through `@muddown/mcp`, start the MCP server with the printed `mcpEnv` (`MUDDOWN_SERVER_URL`) in its environment. `--auth` configures a placeholder GitHub OAuth provider so the server serves the provider-gated `/auth/*` routes (`/auth/ws-ticket` among them); the placeholder cannot complete a real login. The CLI cannot seed a character or print a session token, and `play` always connects as a guest. For seeded or ticketed play, use `startServer({ auth: true })` and `seedCharacter` in code. Exit codes: `serve` returns 0 after a clean SIGINT/SIGTERM stop, 1 if the server exits unexpectedly or fails to stop, and 2 on a usage error or harness error such as a missing server build (the message names the build command). `play` returns 0 on success, 1 on a connect or command failure, and 2 only on a usage error (missing `--url` or commands).

`stub --script links` starts a telnet stub that plays `linksDemoScript()` (one invented room with one of every kind of link, hostile ones included) for trying `/connect` by hand. It prints `{"wsUrl":"ws://localhost:<port>"}` and runs until SIGINT or SIGTERM (exit 0); `--script` is required and `links` is the only script, otherwise it exits 2 with usage. The `telnet-client` skill says what to check.

## Rules

- Only exit code 0 is a pass.
- A failing test may not be made to pass by skipping it, retrying it, adding a sleep, loosening its assertion, or declaring its error as expected.
- Three attempts at fixing a failure, then stop and ask a person.
- Never run a suite against port 3300 or the real database.

If a suite reveals wrong product behavior, do not fix it in the test change. Pin it with `it.fails("<what> (#<issue>)", ...)` and report it.

## Fixture world

`packages/e2e/world/` (region `testland`). Tests rely on these ids.

| Kind | Id | Where | Properties |
|---|---|---|---|
| room | `town-square` | region `testland` | bright; exits north → `armory`, east → `arena`, up → `parlor` |
| room | `armory` | | exit south → `town-square` |
| room | `arena` | | exit west → `town-square` |
| room | `parlor` | | exit down → `town-square`; a fenced code block and a nested list (`## Shelves`) for the Markdown Text tests |
| item | `brass-key` | `armory` | takeable, not equippable, not usable |
| item | `iron-sword` | `armory` | equippable, slot `weapon`, `attackBonus` 2, `damage` `"1d6"` |
| item | `stone-anvil` | `armory` | fixed (cannot be taken) |
| item | `oak-stick`, `flint-shard` | `town-square` | takeable; recipe ingredients |
| item | `flint-axe` | nowhere | recipe result of `oak-stick` + `flint-shard` |
| npc | `sage` | `parlor` | dialogue tree: `start` with two responses leading to nodes `lore` and `farewell`; no combat |
| npc | `training-dummy` | `arena` | combat: hp 6, ac 8, attack bonus 0, damage `"1d1"` |

`town-square` must exist: the server hard-codes it as the guest start and respawn room.

Extend the fixture world when a new mechanic needs an entity it lacks, following the `room-creation`, `item-creation` and `npc-creation` skills; `packages/server/tests/world-integrity.test.ts` checks it. Never use the live world, except in `live-world.test.ts`, which smoke-tests the shipped content.

## Common mistakes

| Mistake | Fix |
|---------|-----|
| Awaiting another player's broadcast with `command` | `command` returns at its own ack. Start `waitFor` before the action that triggers the broadcast, then await it. |
| Asserting on a guest name from the shared server | The harness seeds every server (`seed` defaults to 1), so guest names are deterministic but depend on connection order: a test added above yours changes the name. To pin a name, give the test its own server (`startServer({ worldDir: FIXTURE_WORLD, seed: 1 })`, stopped in `finally`), or seed a character and connect `as` it. |
| More than 5 ticket connects per character per minute | `/auth/ws-ticket` allows 5 per account per 60 s (`TICKET_RATE_LIMIT` in `packages/server/src/auth.ts`); a seeded character is its own account. Reuse a session instead of reconnecting. |
| Adding a sleep to make a test pass | Wait on a condition: `command` for your own reply, `waitFor` for anything else. |
| Ignoring an unexpected stderr line | It is a finding. Fix the cause; use `expectError` only when the test provokes the error on purpose. |
| Not awaiting `expectError` | The line can arrive after the test ends; `await` the returned promise. |
| Declaring an `expectError` pattern the server may not emit | An unmatched pattern is reported as a problem at the end of the test. Declare only lines the test reliably provokes. |
