# Links in the Web Client Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a telnet game sends a link, as an OSC 8 sequence or a Markdown link, a player on `/connect` can use it: it sends a command, fills the input line or opens a web or mail address, and it carries the standard's styles, tooltip, menu, spoiler, selection and timed visibility.

**Architecture:** `@muddown/telnet` turns a link's URI into a checked link record when the sequence arrives, gives each link a key, stores presets, and reports the fifteen `OSC_HYPERLINKS` variables (with `INFO` when the player turns links off). `@muddown/client` carries the records in messages, wraps linked text in elements that hold only a key, and holds a DOM-free `LinkEngine` that decides what an activation does and how a link looks. `/connect` wires clicks, keys, the tooltip, the menu and focus to the engine and carries out its effects.

**Tech Stack:** TypeScript (strict, ES2022, ESM), vitest, Astro, `@playwright/test` (Chromium), Turborepo, `gh stack`.

**Spec:** `docs/superpowers/specs/2026-12-12-telnet-links-design.md` — read it before any task. The links are defined by `packages/spec/standards/osc8-hyperlinks/osc8-hyperlinks.mediawiki` ("the standard"). Markdown links are defined by the *Links* section of `packages/spec/standards/markdown-text/markdown-text-for-muds.mediawiki`. This plan does not restate either. Where this plan and the standard disagree and the plan does not say the difference is deliberate (see *Readings of the standard*), the standard wins: follow it and say so in the task report.

## Global Constraints

- TypeScript strict; `import type` for type-only imports; `node:` prefix for built-ins; `.js` extensions in relative imports; no `any`; no `as` where a type guard works; discriminated unions over optional fields for variants.
- The standard is a draft. Each variable name appears once, in `LINK_FEATURES` in `packages/telnet/src/constants.ts`. Tests may write the literal names.
- No DOM in `packages/telnet` or `packages/client`. `packages/telnet` keeps its rule: no Node built-ins, no timers and no runtime dependencies in `src/` (tests may use `node:fs`). The WHATWG `URL` global is allowed.
- No new runtime dependency anywhere. No code copied from Mudlet, mudlet-web (GPL) or any other client.
- Untrusted input. Every piece of game text that reaches HTML goes through `escapeHtml`, attribute values included. No `a` element, no `href`, no `title` attribute and no inline event handler is ever produced from a telnet game's link. A link's element holds only its key; everything else is set by the page from the engine, as text or as checked values.
- Schemes that give a link, exact: `send:`, `prompt:`, `local:`, `http:`, `https:`, `mailto:`. Every other scheme, `gmcp:`, `telnet:`, `telnets:`, `ftp:` and MUDdown's game schemes (`cmd:`, `go:` and the rest) included, gives no link: the text shows as plain text.
- Limits, exact: 256 presets, 64 menu items, 16 levels of nesting in a configuration, 65,536 characters in an OSC sequence (existing `MAX_OSC`), `delay` and `outputDelay` from 0 to 86,400,000 ms. Past a limit the extra is ignored and the link still works.
- The files in `packages/spec/standards/` are copies. Do not edit them.
- `/play`, the MUDdown server, the telnet bridge and the `"muddown"` link policy do not change. `renderMuddown(muddown: string): string` keeps its signature.
- No captured game text is committed. Stub scripts and test text are written by hand; StickMUD is a private repository. No local machine path appears in any committed file.
- Not in this project: `gmcp:` links, GMCP, the desktop, mobile and terminal apps, remembering that links are off, colour in tooltips, wiki player pages.
- Every commit uses `git commit -s`. No `Co-Authored-By` trailers and no "Generated with" footers, in commits or pull requests.
- Never run `git push --force`, `git reset --hard`, `git clean -f`, `git restore .`, `git checkout .`, `git branch -D`, or `--no-verify`. Keep each git command plain and on its own (no `git -C`, no `cd … &&` before git, no pipes or loops around git).
- A failing test may not be made to pass by skipping it, retrying it, adding a sleep, loosening its assertion, or declaring its error as expected. Three failed attempts at one failure: stop and ask the owner.
- Work happens in the worktree `.claude/worktrees/telnet-links`. Each layer is its own branch, created from the previous layer's branch: `links/design` (this plan) → `links/records` → `links/stream` → `links/engine` → `links/connect` → `links/docs`. Do not push; Task 17 handles shipping.
- Run `npm run test:all` before the last commit of each layer.

## Review Focus

Failure modes the spec implies that are most likely to bite a player. Each has a test in the task named.

1. **A sequence is cut by a frame boundary.** A stream holding an OSC 8 link with a configuration, a preset definition, colour codes and a multi-byte character, split at every byte, gives the same events as when it arrives whole. (Task 6)
2. **A link built to do more than its scheme allows.** `javascript:`, `data:`, `file:` and `SEND:` addresses, `send:a%0Ab`, a `mailto:` with `attach`, markup and quotes in a tooltip, a menu label and a title, a preset named `__proto__`: the record is refused or cleaned, and the page has no `href`, `script` or attribute the game chose. (Tasks 1, 2, 3, 12)
3. **A link is left open, or the game goes away.** A link never ended, a link open when links are turned off, a link still waiting to be shown at disconnect: text after the end sequence is not a link, text after the switch is not a link, and no text stays hidden for good. (Tasks 5, 9, 15)
4. **An action names something that is gone.** A key that has scrolled away, a menu item past the end, a timer firing for a forgotten link, a radio group whose other links scrolled away: nothing happens and nothing throws. (Tasks 8, 9, 14)
5. **A flood.** 257 presets, 65 menu items, a configuration nested 17 deep, a 60,000-character URI, thousands of links in scrollback: the extra is ignored, the link still works, and the engine holds no link the page has trimmed. (Tasks 2, 3, 5, 14)

## Readings of the standard

Decisions this plan makes where the standard leaves room. Each is deliberate; an implementer follows it, and Task 17 lists them for the owner.

1. **A scheme** is `^[a-z][a-z0-9+.-]*:` at the start of the URI. Upper case does not match, so `SEND:look` gives no link.
2. **Percent-decoding never throws.** Each maximal run of `%XX` triplets is decoded as UTF-8; a run that is not valid UTF-8, and a `%` not followed by two hex digits, stays as written.
3. **A command with a control character is refused** (the design's added rule): any character below U+0020, U+007F, or U+0080 to U+009F in the decoded text of `send:` or `prompt:` gives no record. A menu item with such a command is grayed out.
4. **A menu item whose URI has the shape of a scheme the client does not support is grayed out**, not sent as a command. Only a URI that matches no scheme is a command.
5. **`config` and `preset` are reserved only when reported**, as the standard's table says: `config` when any variable from `OSC_HYPERLINKS_STYLE_BASIC` to `OSC_HYPERLINKS_COMPACT` is reported, `preset` when `OSC_HYPERLINKS_PRESETS` is. An unreserved parameter stays in a web address.
6. **Of several `config` parameters, the first that counts is used.** The same for `preset`.
7. **Short names are expanded before a preset is merged**, in the preset and in the link's own configuration. Where an object holds a full name and its short name, the full name wins.
8. **An empty tooltip is no tooltip.** A menu with no usable item is no menu.
9. **A `preset:` sequence ends any link already open**, as every opening sequence does. Text between it and its end sequence is plain text.
10. **While links are off, a sequence that opens a link ends any open link and opens none.**
11. **`delay` on a `conceal` link starts at the activation**, as the bullet under the table says. It does not hide the link on a timer by itself.
12. **A link that arrives hidden always keeps its space**, even with `wholeline`. `wholeline` applies when a link that was showing hides.
13. **A state applies only if the game gave it a style.** The look is the base style, then `any-link`, then the highest-priority state that both applies and has a style.
14. **The link tables in an envelope are trusted as typed.** They are built in the same process by `TelnetMessageBuilder`. The specification says a client that takes them from a network must check them; no client does yet.

---

## File structure

| File | Responsibility |
|------|----------------|
| `packages/shared/src/index.ts` | Types: `LinkAction`, `LinkLook`, `LinkStyle`, `LinkConfig`, `LinkRecord`, `LinkTable`, `LinkPresets`; `TextStyle.link` becomes a key; tables on the envelopes |
| `packages/telnet/src/constants.ts` | `LINK_FEATURES`, `LinkFeature`, the three limits |
| `packages/telnet/src/links.ts` (new) | `readLink`, `readPreset`, `definePreset`: URI to action, parameters, web and mail addresses |
| `packages/telnet/src/link-config.ts` (new) | The configuration: types of members, booleans, colours, line styles, short names, merge, limits |
| `packages/telnet/src/link-colors.ts` (new) | The CSS named colours as numbers |
| `packages/telnet/src/link-text.ts` (new) | `describeAction`, `honestText`, `selectionCallback` |
| `packages/telnet/tests/link-table.json` (new) | The table of URIs and the record each must give |
| `packages/telnet/src/ansi.ts`, `lines.ts`, `markdown.ts`, `negotiator.ts`, `client.ts` | Keys, records and presets in the stream; the variables; `INFO`; the switch; the prompt-end event |
| `packages/client/src/telnet-messages.ts`, `terminal-message.ts`, `telnet-session.ts` | Tables in messages; the session's option, switch and prompt-end event |
| `packages/client/src/link-engine.ts` (new) | `LinkEngine`: activation, selection, visibility, look, what a link says |
| `packages/client/src/text-runs.ts`, `markdown-html.ts`, `markdown-transcript.ts` | Wrapping linked text; the `"osc8"` policy; Markdown links to records |
| `packages/harness/src/telnet-scripts.ts` | `osc8`, `linksScript`, `linksDemoScript` |
| `apps/website/src/lib/connect-links.ts` (new) | The page's link code: events, tooltip, menu, focus, effects |
| `apps/website/src/pages/connect.astro`, `src/styles/global.css`, `src/lib/connect.ts` | Wiring, the *Links* button, the look, `CONNECT_LINK_FEATURES` |
| `packages/spec/SPECIFICATION.md` | §6.2.1, §6.5, version `0.3.0-draft` |

---

## Layer 1 — Link records (branch `links/records`)

Pure functions and types. Nothing changes for a player.

### Task 1: Types, features, and the action of a link

**Files:**
- Modify: `packages/shared/src/index.ts`, `packages/telnet/src/constants.ts`, `packages/telnet/src/index.ts`
- Create: `packages/telnet/src/links.ts`, `packages/telnet/tests/link-table.json`, `packages/telnet/tests/links.test.ts`

**Interfaces:**
- Produces, in `@muddown/shared`:

```ts
export type LinkAction =
  | { kind: "send"; command: string }
  | { kind: "prompt"; text: string }
  | { kind: "local" }
  | { kind: "web"; url: string }     // http or https, reserved parameters removed, otherwise as sent
  | { kind: "mail"; url: string };   // rebuilt from recipients, subject and body
export interface LinkColor { r: number; g: number; b: number }
export type LineStyle = "solid" | "wavy" | "dotted" | "dashed";
export interface LinkLook {
  color?: LinkColor; bg?: LinkColor; bold?: boolean; italic?: boolean;
  underline?: LineStyle | false; overline?: LineStyle | false; strikethrough?: LineStyle | false;
  decorationColor?: LinkColor;
}
export type LinkState = "disabled" | "active" | "hover" | "focus-visible" | "focus" | "selected" | "visited" | "link" | "any-link";
export interface LinkStyle extends LinkLook { states?: Partial<Record<LinkState, LinkLook>> }
export type LinkMenuItem = { kind: "item"; label: string; action: LinkAction | null } | { kind: "separator" };
export interface LinkVisibility {
  action: "conceal" | "reveal" | "reveal-then-conceal"; delay: number; wholeline: boolean;
  expire?: { input: boolean; prompt: boolean; output: boolean; outputDelay: number };
}
export interface LinkSelection { group: string; value: string; exclusive: boolean; toggle: boolean; selected: boolean }
export interface LinkConfig {
  style?: LinkStyle; tooltip?: string; menu?: LinkMenuItem[]; title?: { text: string; look?: LinkLook };
  visibility?: LinkVisibility; spoiler?: true; disabled?: true; selection?: LinkSelection;
}
export interface LinkRecord { action: LinkAction; config?: LinkConfig }
export type LinkTable = { [key: string]: LinkRecord };
/** Presets by name, each a configuration as parsed JSON with short names expanded. Not yet checked. */
export type LinkPresets = { readonly [name: string]: unknown };
```

- Produces, in `@muddown/telnet`: `LINK_FEATURES` (the fifteen names, in the order of the standard's table), `type LinkFeature`, `MAX_PRESETS = 256`, `MAX_MENU_ITEMS = 64`, `MAX_CONFIG_DEPTH = 16`, and

```ts
export interface LinkContext { features: ReadonlySet<LinkFeature>; presets?: LinkPresets }
export function readLink(uri: string, context: LinkContext): LinkRecord | null;
```

- [ ] **Step 1: Write the table and its test.** `link-table.json` is an array of rows `{ "id", "uri", "features"?, "presets"?, "record" }`. `features` defaults to every name except `OSC_HYPERLINKS_GMCP`. `links.test.ts` loads the file with `node:fs`, checks that ids are unique, and runs `it.each` rows: `expect(readLink(row.uri, context)).toEqual(row.record)`. Rows for this task:

```json
[
  { "id": "send", "uri": "send:look", "record": { "action": { "kind": "send", "command": "look" } } },
  { "id": "send-decodes-once", "uri": "send:cast%20fireball%2520", "record": { "action": { "kind": "send", "command": "cast fireball%20" } } },
  { "id": "send-plus-is-not-space", "uri": "send:a+b", "record": { "action": { "kind": "send", "command": "a+b" } } },
  { "id": "send-empty", "uri": "send:", "record": { "action": { "kind": "send", "command": "" } } },
  { "id": "send-question-encoded", "uri": "send:who%3F", "record": { "action": { "kind": "send", "command": "who?" } } },
  { "id": "send-query-not-in-command", "uri": "send:look?x=1", "record": { "action": { "kind": "send", "command": "look" } } },
  { "id": "send-bad-escape-kept", "uri": "send:give 100% and %zz %ff", "record": { "action": { "kind": "send", "command": "give 100% and %zz %ff" } } },
  { "id": "send-utf8", "uri": "send:say%20%C3%A9", "record": { "action": { "kind": "send", "command": "say é" } } },
  { "id": "send-line-end-refused", "uri": "send:a%0Ab", "record": null },
  { "id": "send-esc-refused", "uri": "send:a%1Bb", "record": null },
  { "id": "prompt", "uri": "prompt:cast%20fireball", "record": { "action": { "kind": "prompt", "text": "cast fireball" } } },
  { "id": "prompt-cr-refused", "uri": "prompt:a%0Db", "record": null },
  { "id": "local", "uri": "local:", "record": { "action": { "kind": "local" } } },
  { "id": "local-reserved-part-ignored", "uri": "local:anything", "record": { "action": { "kind": "local" } } },
  { "id": "web", "uri": "https://www.example.com/a?b=1#c", "record": { "action": { "kind": "web", "url": "https://www.example.com/a?b=1#c" } } },
  { "id": "web-http", "uri": "http://example.com", "record": { "action": { "kind": "web", "url": "http://example.com" } } },
  { "id": "web-no-host", "uri": "https://", "record": null },
  { "id": "web-space", "uri": "https://example.com/a b", "record": null },
  { "id": "web-tab", "uri": "https://exa\tmple.com/", "record": null },
  { "id": "mail", "uri": "mailto:admin@example.com?subject=Bug%20report", "record": { "action": { "kind": "mail", "url": "mailto:admin%40example.com?subject=Bug%20report" } } },
  { "id": "mail-drops-attach", "uri": "mailto:a@example.com?attach=/etc/passwd&body=hi&cc=b@example.com", "record": { "action": { "kind": "mail", "url": "mailto:a%40example.com?cc=b%40example.com&body=hi" } } },
  { "id": "mail-hidden-field-refused", "uri": "mailto:a@example.com%3Fattach=x", "record": null },
  { "id": "mail-no-recipient", "uri": "mailto:?subject=x", "record": null },
  { "id": "scheme-upper-case", "uri": "SEND:look", "record": null },
  { "id": "javascript", "uri": "javascript:alert(1)", "record": null },
  { "id": "data", "uri": "data:text/html,<script>alert(1)</script>", "record": null },
  { "id": "file", "uri": "file:///etc/passwd", "record": null },
  { "id": "ftp", "uri": "ftp://example.com/file", "record": null },
  { "id": "telnet", "uri": "telnet://games.example:4000", "record": null },
  { "id": "gmcp", "uri": "gmcp:IRE.Target.Set%20%22rat%22", "record": null },
  { "id": "muddown-game-scheme", "uri": "cmd:drop all", "record": null },
  { "id": "no-scheme", "uri": "look", "record": null },
  { "id": "empty", "uri": "", "record": null },
  { "id": "send-not-reported", "uri": "send:look", "features": ["OSC_HYPERLINKS"], "record": null },
  { "id": "web-not-reported", "uri": "https://example.com", "features": ["OSC_HYPERLINKS_SEND"], "record": null }
]
```

The rebuilt mail address is `mailto:` + the address list, then `?` and the kept fields in the order `to`, `cc`, `bcc`, `subject`, `body`, each value passed through `encodeURIComponent` after decoding. The address list is passed through `encodeURIComponent` too, with `,` kept.

- [ ] **Step 2: Run it and see it fail.** Run: `cd packages/telnet && npx vitest run tests/links.test.ts`. Expected: FAIL, `readLink` is not exported.
- [ ] **Step 3: Add the types to `packages/shared/src/index.ts`, the constants to `constants.ts`, and write `readLink` in `links.ts`** for the action only (the configuration comes in Task 2). The scheme decides the feature that must be reported: `send:` → `OSC_HYPERLINKS_SEND`, `prompt:` → `OSC_HYPERLINKS_PROMPT`, `local:` → `OSC_HYPERLINKS_LOCAL`, `http:`, `https:`, `mailto:` → `OSC_HYPERLINKS`. A web address is checked with `new URL()` (it must parse, with a host) and must hold no character at or below U+0020 and no U+007F; the record keeps the string as sent. Export `links.ts` from `index.ts`.
- [ ] **Step 4: Run the test and the package's suite.** Run: `cd packages/telnet && npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add packages/shared/src/index.ts packages/telnet`, then `git commit -s -m "feat(telnet,shared): link records and the action of a link"`.

### Task 2: Parameters, style, states and tooltip

**Files:**
- Create: `packages/telnet/src/link-config.ts`, `packages/telnet/src/link-colors.ts`
- Modify: `packages/telnet/src/links.ts`, `packages/telnet/tests/link-table.json`
- Test: `packages/telnet/tests/links.test.ts` (the table), `packages/telnet/tests/link-config.test.ts` (new)

**Interfaces:**
- Consumes: `readLink`, `LinkContext`, the shared types (Task 1).
- Produces, in `link-config.ts`:

```ts
/** A `config` value as parsed JSON, with short names expanded when `compact` is true. Null when it is not an object or nests too deep. */
export function parseConfig(json: string, compact: boolean): { [name: string]: unknown } | null;
/** The members the client reports, each checked. Unknown members and wrong types are dropped. */
export function checkConfig(source: { [name: string]: unknown }, context: LinkContext): LinkConfig | undefined;
export function readBoolean(value: unknown): boolean | undefined;
export function readColor(value: unknown): LinkColor | undefined;
```

- [ ] **Step 1: Add rows to the table.** In the rows below, `C(x)` stands for `encodeURIComponent(JSON.stringify(x))`; write the encoded text in the file.

| id | uri | record (beside the action) |
|----|-----|----------------------------|
| `config-style` | `send:attack?config=C({"style":{"color":"red"}})` | `config.style.color = {r:255,g:0,b:0}` |
| `config-all-style-props` | `send:x?config=C({"style":{"color":"#ff6600","bg":"#abc","bold":true,"italic":"1","underline":"dotted","overline":true,"strikethrough":"false","text-decoration-color":"rgb(0, 50%, 255)"}})` | `color {255,102,0}`, `bg {170,187,204}`, `bold true`, `italic true`, `underline "dotted"`, `overline "solid"`, `strikethrough false`, `decorationColor {0,128,255}` |
| `config-underline-other-string` | `…{"style":{"underline":"double"}}` | `underline "solid"` |
| `config-bad-color-ignored` | `…{"style":{"color":"notacolor","bold":true}}` | `style = {bold:true}` |
| `config-states` | `…{"style":{"color":"blue","hover":{"color":"red"},"visited":{"color":"purple"}}}` | `style.states.hover.color`, `style.states.visited.color` |
| `config-state-in-state-ignored` | `…{"style":{"hover":{"hover":{"color":"red"},"bold":true}}}` | `style.states.hover = {bold:true}` |
| `config-tooltip` | `send:examine%20gate?config=C({"tooltip":"Examine the iron gate"})` | `config.tooltip` |
| `config-tooltip-wrong-type` | `…{"tooltip":5}` | no `config` |
| `config-tooltip-empty` | `…{"tooltip":""}` | no `config` |
| `config-unknown-member` | `…{"nope":1,"tooltip":"t"}` | `config = {tooltip:"t"}` |
| `config-not-json` | `send:look?config=%7Bnot` | action only |
| `config-array` | `send:look?config=C([1])` | action only |
| `config-not-starting-with-brace` | `send:look?config=1` | action only |
| `config-first-of-two` | `send:look?config=C({"tooltip":"a"})&config=C({"tooltip":"b"})` | `tooltip "a"` |
| `config-name-encoded-not-reserved` | `https://example.com/?%63%6F%6E%66%69%67=1` | `url` unchanged |
| `web-config-removed` | `https://example.com/p?a=1&config=C({"tooltip":"t"})&b=2#f` | `url "https://example.com/p?a=1&b=2#f"`, `tooltip "t"` |
| `web-only-config-removed` | `https://example.com/p?config=C({"tooltip":"t"})` | `url "https://example.com/p"` |
| `web-config-kept-when-not-reported` | same uri as `web-config-removed`, `features: ["OSC_HYPERLINKS"]` | `url` as sent, no `config` |
| `short-names` | `send:x?config=C({"s":{"c":"red","b":true,"h":{"c":"yellow"}},"t":"tip"})` | full names |
| `short-names-not-reported` | same, features without `OSC_HYPERLINKS_COMPACT` | action only |
| `short-and-full-full-wins` | `…{"t":"short","tooltip":"full"}` | `tooltip "full"` |
| `style-not-reported` | `…{"style":{"color":"red"},"tooltip":"t"}`, features without `OSC_HYPERLINKS_STYLE_BASIC` | `config = {tooltip:"t"}` |
| `states-not-reported` | `config-states` uri, features without `OSC_HYPERLINKS_STYLE_STATES` | `style = {color: blue}` |
| `config-too-deep` | a configuration nested 17 objects deep | action only |

- [ ] **Step 2: Write `link-config.test.ts`:** `readBoolean` gives `true` for `true`, `"true"`, `"TRUE"`, `"1"`, `1`; `false` for `false`, `"false"`, `"0"`, `0`; `undefined` for `"yes"`, `2`, `null`, `{}`. `readColor` gives numbers for `"DodgerBlue"` (`30,144,255`), `"#F60"`, `"#ff6600"`, `"rgb(255,0,0)"`, `"rgb( 100% , 0% , 50% )"`; `undefined` for `"rgb(256,0,0)"`, `"#ff66"`, `"transparent"`, `"currentcolor"`, `"url(x)"`, `5`.
- [ ] **Step 3: Run both and see them fail.** Run: `cd packages/telnet && npx vitest run tests/links.test.ts tests/link-config.test.ts`.
- [ ] **Step 4: Implement.** `link-colors.ts` exports the 148 CSS named colours as a map from lower-case name to `[r, g, b]`. `links.ts` splits the query on `&`, compares names before decoding, and, for a web address, removes reserved parameters between the first `?` and the first `#` after it, dropping the `?` when nothing is left. `parseConfig` decodes (reading 2), parses, refuses a non-object and a depth over `MAX_CONFIG_DEPTH`, and expands short names (the standard's *Short Names* tables: top level, `style`, each state object, and the `title` object; never inside an array). `checkConfig` reads `style` and its states (`OSC_HYPERLINKS_STYLE_BASIC`, `OSC_HYPERLINKS_STYLE_STATES`) and `tooltip` (`OSC_HYPERLINKS_TOOLTIP`) in this task.
- [ ] **Step 5: Run the package's suite.** Expected: PASS.
- [ ] **Step 6: Commit.** `git commit -s -m "feat(telnet): link parameters, style, states and tooltip"`.

### Task 3: Menu, visibility, spoiler, disabled, selection and presets

**Files:**
- Modify: `packages/telnet/src/link-config.ts`, `packages/telnet/src/links.ts`, `packages/telnet/tests/link-table.json`
- Test: `packages/telnet/tests/links.test.ts` (the table), `packages/telnet/tests/link-presets.test.ts` (new)

**Interfaces:**
- Produces, in `links.ts`:

```ts
/** The name and configuration of a `preset:` URI, or null when it is not one or has no name. */
export function readPreset(uri: string, compact: boolean): { name: string; config: { [name: string]: unknown } } | null;
/** A new table with the preset set. At MAX_PRESETS names a new name is ignored; an existing name is replaced. */
export function definePreset(presets: LinkPresets | undefined, name: string, config: { [name: string]: unknown }): LinkPresets;
```

A table from `definePreset` has no prototype, and `readLink` looks a name up with `Object.hasOwn`.

- [ ] **Step 1: Add rows to the table.**

| id | configuration (on `send:x` unless said) | record |
|----|------------------------------------------|--------|
| `menu` | `{"menu":[{"Attack":"send:attack"},"-",{"Flee":"flee"},{"Ask":"prompt:ask%20"}]}` | items: send `attack`; separator; send `flee`; prompt `ask ` |
| `menu-no-scheme-not-decoded` | `{"menu":[{"Say":"say 100%25"}]}` | send `say 100%25` |
| `menu-several-members` | `{"menu":[{"A":"send:a","B":"send:b"}]}` | two items, `A` then `B` |
| `menu-local-left-out` | `{"menu":[{"A":"send:a"},{"N":"local:"}]}` | one item |
| `menu-unsupported-grayed` | `{"menu":[{"T":"gmcp:IRE.Target.Set"},{"J":"javascript:alert(1)"},{"G":"telnet://h:1"}]}` | three items, each `action: null` |
| `menu-control-char-grayed` | `{"menu":[{"X":"a\nb"}]}` | `action: null` |
| `menu-other-items-ignored` | `{"menu":[5,null,{"A":7},{"B":"send:b"}]}` | one item `B` |
| `menu-65-items` | 65 items | the first 64 |
| `menu-empty` | `{"menu":[]}` | no `config` |
| `menu-web-item-config-removed` | `{"menu":[{"W":"https://example.com/?config=%7B%7D&a=1"}]}` | web `https://example.com/?a=1` |
| `title-string` | `{"title":"Stew","menu":[{"Eat":"send:eat"}]}` | `title = {text:"Stew"}` |
| `title-object` | `{"title":{"text":"Stew","style":{"bold":true}},"menu":[…]}` | `title = {text, look:{bold:true}}` |
| `title-without-menu` | `{"title":"Stew"}` | no `config` |
| `visibility` | `{"visibility":{"action":"conceal","delay":5000,"wholeline":"true","expire":{"prompt":true}}}` | `{action:"conceal",delay:5000,wholeline:true,expire:{input:false,prompt:true,output:false,outputDelay:500}}` |
| `visibility-array-form` | `{"visibility":{"action":["reveal","conceal"]}}` | `action "reveal-then-conceal"`, `delay 0`, `wholeline false` |
| `visibility-case` | `{"visibility":{"action":"REVEAL"}}` | `action "reveal"` |
| `visibility-delay-clamped` | `{"visibility":{"action":"reveal","delay":-5}}` and `delay: 999999999` | `0` and `86400000` |
| `visibility-no-action` | `{"visibility":{"delay":5}}` | no `config` |
| `spoiler` | `{"spoiler":"1"}` | `spoiler true` |
| `spoiler-not-boolean` | `{"spoiler":"yes"}` | no `config` |
| `disabled` | `{"disabled":true}` | `disabled true` |
| `selection` | `{"selection":{"group":"stance","value":"defensive"}}` | `{group,value,exclusive:true,toggle:true,selected:false}` |
| `selection-disabled-inside` | `{"selection":{"group":"g","value":"v","disabled":true}}` | `disabled true` and the selection |
| `selection-no-group` | `{"selection":{"value":"v"}}` | no `config` |
| `preset` | `send:attack?preset=danger`, presets `{danger:{style:{color:"red",bold:true}}}` | `style = {color: red, bold: true}` |
| `preset-merged` | `send:attack?preset=danger&config=C({"style":{"bold":false},"tooltip":"Attack"})` | `color red`, `bold false`, `tooltip` |
| `preset-array-replaced` | preset with a two-item menu, link with a one-item menu | the link's menu |
| `preset-unknown` | `send:attack?preset=nope` | action only |
| `preset-proto-name` | `send:attack?preset=__proto__`, no presets | action only |
| `preset-not-reported` | `preset` row, features without `OSC_HYPERLINKS_PRESETS` | action only |
| `preset-scheme-is-not-a-link` | `preset:danger?config=C({})` | `null` |
| one `…-not-reported` row for each of menu, visibility, spoiler, disabled, selection | that member alone, its variable left out | no `config` |

- [ ] **Step 2: Write `link-presets.test.ts`:** `readPreset("preset:danger?config=…", true)` gives the name and the configuration with short names expanded; `readPreset("preset:?config=…", true)` and `readPreset("send:x", true)` give `null`; a name is taken as written (`preset:a%20b` is the name `a%20b`); `definePreset` returns a new table and leaves the old one unchanged; a second definition replaces the first; the 257th new name is ignored and the first 256 remain; a preset named `__proto__` is stored and found, and `({}).polluted` stays `undefined`.
- [ ] **Step 3: Run and see them fail**, then **implement** the remaining members in `checkConfig`, the merge in `readLink` (object by object, the link's value winning, arrays and other values replacing), `readPreset` and `definePreset`. A menu item's action comes from `readLink` on the item's URI with the same features and no presets, keeping the action and dropping any configuration; a URI that matches no scheme is `{ kind: "send", command: uri }` when `OSC_HYPERLINKS_SEND` is reported and the control-character rule passes.
- [ ] **Step 4: Run the package's suite.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(telnet): link menus, visibility, selection and presets"`.

### Task 4: What a link says

**Files:**
- Create: `packages/telnet/src/link-text.ts`, `packages/telnet/tests/link-text.test.ts`
- Modify: `packages/telnet/src/index.ts`

**Interfaces:**
- Produces:

```ts
/** What activating does, with the command or address in its honest form. "" for a local action. */
export function describeAction(action: LinkAction): string;
/** Text with invisible and direction-reordering characters shown as \u{…}. "written" keeps U+200C, U+200D and the tag characters. */
export function honestText(text: string, kind: "target" | "written"): string;
/** The action a selection link runs: the command with `selected` added to its query. Other kinds are returned unchanged. */
export function selectionCallback(action: LinkAction, selected: boolean): LinkAction;
```

- [ ] **Step 1: Write the failing tests.**

```ts
expect(describeAction({ kind: "send", command: "look" })).toBe("Send: look");
expect(describeAction({ kind: "send", command: "" })).toBe("Send an empty line");
expect(describeAction({ kind: "prompt", text: "cast fireball" })).toBe("Prompt: cast fireball");
expect(describeAction({ kind: "web", url: "https://www.example.com" })).toBe("Open browser to: https://www.example.com");
expect(describeAction({ kind: "mail", url: "mailto:admin%40example.com?subject=Bug" })).toBe("Write an email to: admin@example.com");
expect(describeAction({ kind: "local" })).toBe("");
expect(describeAction({ kind: "send", command: "say \u{202E}evil" })).toBe("Send: say \\u{202E}evil");

expect(honestText("a\u{200B}b\u{202E}c\u{AD}d\u{FEFF}e", "target")).toBe("a\\u{200B}b\\u{202E}c\\u{AD}d\\u{FEFF}e");
expect(honestText("\u{200D}\u{200C}\u{E0067}", "target")).toBe("\\u{200D}\\u{200C}\\u{E0067}");
expect(honestText("👨\u{200D}🍳 می\u{200C}خواهم \u{E0067}", "written")).toBe("👨\u{200D}🍳 می\u{200C}خواهم \u{E0067}");
expect(honestText("a\u{202E}b\tc", "written")).toBe("a\\u{202E}b\\u{9}c");

expect(selectionCallback({ kind: "send", command: "stance defensive" }, true)).toEqual({ kind: "send", command: "stance defensive?selected=true" });
expect(selectionCallback({ kind: "send", command: "stance defensive" }, false)).toEqual({ kind: "send", command: "stance defensive?selected=false" });
expect(selectionCallback({ kind: "send", command: "react?type=thumbs up" }, true)).toEqual({ kind: "send", command: "react?type=thumbs%20up&selected=true" });
expect(selectionCallback({ kind: "send", command: "react?selected=false&type=x" }, true)).toEqual({ kind: "send", command: "react?type=x&selected=true" });
expect(selectionCallback({ kind: "prompt", text: "vote" }, true)).toEqual({ kind: "prompt", text: "vote?selected=true" });
expect(selectionCallback({ kind: "web", url: "https://example.com" }, true)).toEqual({ kind: "web", url: "https://example.com" });
```

- [ ] **Step 2: Run and see it fail.** Run: `cd packages/telnet && npx vitest run tests/link-text.test.ts`.
- [ ] **Step 3: Implement.** `honestText` escapes, as `\u{HEX}` in upper-case hex: U+0000–U+001F, U+007F–U+009F, U+00AD, U+061C, U+180E, U+200B–U+200F, U+2028–U+202E, U+2060–U+2069, U+FEFF, U+FFF9–U+FFFB and U+E0000–U+E007F. With `"written"` it leaves U+200C, U+200D and U+E0020–U+E007F alone. `selectionCallback` splits the command at its first `?`, drops every `selected` parameter, encodes each remaining name and value with `encodeURIComponent`, and appends `selected=true` or `selected=false`.
- [ ] **Step 4: Run the package's suite, then `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(telnet): what a link says, and the selection callback"`.

---

## Layer 2 — The stream (branch `links/stream`)

### Task 5: Keys, records and presets in the stream

**Files:**
- Modify: `packages/telnet/src/ansi.ts`, `lines.ts`, `markdown.ts`, `packages/shared/src/index.ts` (the comment on `TextStyle.link`)
- Test: `packages/telnet/tests/ansi.test.ts`, `lines.test.ts`, `markdown-tracker.test.ts`

**Interfaces:**
- Consumes: `readLink`, `readPreset`, `definePreset`, `LINK_FEATURES` (Layer 1).
- Produces:

```ts
// ansi.ts
export class AnsiParser {
  constructor(options?: { links?: ReadonlySet<LinkFeature> });   // left out: every link gets a key and no record, as before
  setLinks(on: boolean): void;                                   // off: reading 10
}
export type AnsiEvent = /* existing kinds */
  | { kind: "link"; key: string; record: LinkRecord }            // right after the sequence that opened it, before its text
  | { kind: "presets"; presets: LinkPresets };                   // after a preset: sequence that defined one
// lines.ts: `line` and `prompt` events gain `links?: LinkTable`, the records of the keys their runs hold
// markdown.ts: `markdown-line` gains `links?: LinkTable` and `presets?: LinkPresets` (the table in force at the line's end)
```

`TextStyle.link` is now a key: `"l1"`, `"l2"`, … counted for each parser. A link with no record still has a key. `presets` events stop at the tracker and are not client events.

- [ ] **Step 1: Write the failing tests.** With `OPEN(uri) = "\x1b]8;;" + uri + "\x1b\\"` and `END = "\x1b]8;;\x1b\\"`:
  - `ansi.test.ts`: `OPEN("send:look") + "a" + END + "b"` with every feature gives a `link` event `{ key: "l1", record: { action: { kind: "send", command: "look" } } }`, text `a` with `style.link === "l1"`, and text `b` with no link. Two links with the same URI get `l1` and `l2`. `OPEN("gmcp:X.Y")` gives a key on the text and no `link` event. A link with `BEL` as terminator works. A link opened while another is open ends the first. `OPEN("preset:danger?config=…")` gives a `presets` event and no key on the text that follows; a later `send:attack?preset=danger` link carries the preset's style; a preset redefined between two links gives each link the definition before it. With no `links` option, `OPEN("send:look") + "a"` gives a key, no `link` event. After `setLinks(false)`: an open link still ends at `END`; `OPEN("send:x") + "a"` gives text with no key; a `preset:` sequence still defines; a link open before the switch and followed by another `OPEN` ends there. A 60,000-character URI is read, and a 70,000-character one is abandoned as today.
  - `lines.test.ts`: a line whose runs hold `l1` and `l2` carries `links` with both records; a link over two lines puts its record on both `line` events; a line with only a recordless key has no `links`.
  - `markdown-tracker.test.ts`: a Markdown line with an OSC 8 link in it has the key in `ranges` and the record in `links`; a Markdown line after a preset definition carries `presets`, and one before any definition does not; two Markdown lines with a redefinition between them carry different tables.
- [ ] **Step 2: Run and see them fail.** Run: `cd packages/telnet && npx vitest run tests/ansi.test.ts tests/lines.test.ts tests/markdown-tracker.test.ts`.
- [ ] **Step 3: Implement.** The parser holds the features, the presets table and the switch. On an OSC 8 with an address: when links are off, end any open link and stop; when the address is a `preset:` URI and `OSC_HYPERLINKS_PRESETS` is in the features, define it, end any open link and emit `presets`; otherwise take the next key and, when `readLink` gives a record, emit `link`. `LineAssembler` keeps the records of the keys on the line being built, and of the link still open, and attaches them to the event. `MarkdownTracker` keeps the last `presets` table.
- [ ] **Step 4: Run the package's suite**, the Markdown vector suite included. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(telnet): link keys, records and presets in the stream"`.

### Task 6: The variables, `INFO`, the switch and the prompt-end event

**Files:**
- Modify: `packages/telnet/src/negotiator.ts`, `client.ts`
- Test: `packages/telnet/tests/negotiator-subs.test.ts`, `client.test.ts`

**Interfaces:**
- Produces:

```ts
// negotiator.ts
export interface NegotiatorOptions { /* existing */ links?: readonly LinkFeature[] }
export class Negotiator { setLinks(on: boolean): NegotiatorEffect[] }
// client.ts
export type ClientEvent = /* existing */ | { kind: "prompt-end" };
export class TelnetClient { setLinks(on: boolean): ClientEvent[] }
```

`TelnetClientOptions` already extends `NegotiatorOptions`, so `links` reaches both the negotiator and the parser.

- [ ] **Step 1: Write the failing tests.**
  - `negotiator-subs.test.ts`: with `links: ["OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND"]`, `SEND USERVAR "OSC_HYPERLINKS" USERVAR "OSC_HYPERLINKS_SEND" USERVAR "OSC_HYPERLINKS_MENU"` is answered `IS` with `"1"`, `"1"`, `"0"`. With no `links` option every one of the fifteen is `"0"`. A bare `USERVAR` request lists `MARKDOWN` and all fifteen. `setLinks(false)` after that first request gives one effect whose bytes are `IAC SB NEW-ENVIRON INFO(2) USERVAR "OSC_HYPERLINKS" VALUE "0" USERVAR "OSC_HYPERLINKS_SEND" VALUE "0" USERVAR "OSC_HYPERLINKS_MENU" VALUE "0" IAC SE`, in the order asked; `setLinks(true)` then gives `"1"`, `"1"`, `"0"`. After a bare `USERVAR` request, `INFO` lists all fifteen. `setLinks(false)` before the game has asked about any name gives no effect, and a later `SEND` is answered with `"0"`. `setLinks(false)` twice gives no second effect. `setLinks` before NEW-ENVIRON is on gives no effect.
  - `client.test.ts`: `GA` and `EOR` each give a `prompt-end` event after the prompt's events. `setLinks(false)` returns the `send` event with the `INFO` bytes, and a link sent after it has no key. **Review Focus 1:** a sample stream (a preset definition, `OPEN` with a percent-encoded configuration, coloured text with `é`, `END`, a line end, `GA`) fed whole and fed split at every byte gives the same client events.
- [ ] **Step 2: Run and see them fail.** Run: `cd packages/telnet && npx vitest run tests/negotiator-subs.test.ts tests/client.test.ts`.
- [ ] **Step 3: Implement.** The negotiator adds the fifteen names to its user variables, remembers every `OSC_HYPERLINKS` name asked about (a bare `USERVAR`, or a request with no names, asks about all fifteen), and reports `"0"` for all while links are off.
- [ ] **Step 4: Run the package's suite, then `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(telnet): report link capabilities, with INFO when links are turned off"`.

---

## Layer 3 — Messages and the engine (branch `links/engine`)

### Task 7: Tables in messages, the session, and the specification

**Files:**
- Modify: `packages/shared/src/index.ts`, `packages/client/src/terminal-message.ts`, `telnet-messages.ts`, `telnet-session.ts`, `packages/spec/SPECIFICATION.md`
- Test: `packages/client/tests/telnet-messages.test.ts`, `telnet-session.test.ts`, `terminal-message.test.ts`

**Interfaces:**
- Produces:

```ts
// shared: TerminalMessage.meta.terminal gains `links?: LinkTable`
// shared: ServerMessage.meta gains `links?: LinkTable` and `presets?: LinkPresets`
// telnet-session.ts
export interface TelnetSessionOptions { /* existing */ links?: readonly LinkFeature[] }
export interface TelnetSessionEvents { /* existing */ onPromptEnd?: () => void }
export class TelnetSession { setLinks(on: boolean): void }
```

- [ ] **Step 1: Write the failing tests.** A terminal message built from two lines, one holding `l1` and one `l2`, has `meta.terminal.links` with both records, and none when no line has a record. A Markdown message carries `meta.links` for the OSC 8 keys in its `styles`, and `meta.presets` when its lines carried one. Two Markdown lines of one message with different `presets` tables go out as two envelopes, the second with `meta.continues`. A session with `links` passes them to the client; `setLinks(false)` sends the `INFO` bytes on the socket; `onPromptEnd` fires on `GA`.
- [ ] **Step 2: Run and see them fail.** Run: `cd packages/client && npx vitest run tests/telnet-messages.test.ts tests/telnet-session.test.ts tests/terminal-message.test.ts`.
- [ ] **Step 3: Implement**, then **change the specification**:
  - §6.5: a `terminal` envelope MAY hold `links`, a table from a key to a link record; a style's `link` is a key, and a key with no entry is not a link. Describe a record (the action kinds and the configuration members) by reference to the OSC 8 standard, with one example.
  - §6.2.1: `links` for the keys in `styles`, and `presets`, the presets in force for the Markdown links in `muddown`. Replace "A client MUST NOT make a link from a style's `link`" and the sentence that a link "is drawn as its text, with nothing to activate" with: a client MAY make a link only from a record or from a destination read under the OSC 8 standard's rules; it MUST NOT read a telnet game's destination as a MUDdown game link scheme; a client that receives these tables over a network MUST check them as it would check a URI.
  - The version becomes `0.3.0-draft` wherever the specification states it. Search the repository for `0.2.0-draft` and update the references that name the current version.
- [ ] **Step 4: Run the package's suite and `npx turbo run build`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(client,shared,spec): link tables in terminal and Markdown messages"`.

### Task 8: The engine — activation, selection, menus and looks

**Files:**
- Create: `packages/client/src/link-engine.ts`, `packages/client/tests/link-engine.test.ts`
- Modify: `packages/client/src/index.ts`

**Interfaces:**
- Consumes: `describeAction`, `honestText`, `selectionCallback` from `@muddown/telnet`.
- Produces:

```ts
export interface LinkClock { now(): number; setTimeout(run: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }
export type LinkEffect =
  | { kind: "send"; line: string }
  | { kind: "fill"; text: string }
  | { kind: "open"; target: "web" | "mail"; url: string }
  | { kind: "menu"; key: string }                       // show this link's menu
  | { kind: "redraw"; keys: string[] }                  // their view changed
  | { kind: "hide"; key: string; wholeline: boolean }
  | { kind: "show"; key: string };
export type LinkRole = "link" | "button" | "radio" | "checkbox" | "note";
export interface LinkPointer { hover?: boolean; active?: boolean; focus?: boolean; focusVisible?: boolean }
export interface LinkView {
  role: LinkRole; tabStop: boolean; tooltip: string; look: LinkLook;
  visited: boolean; disabled: boolean; checked?: boolean; hasMenu: boolean; covered: boolean; hidden: boolean;
}
export interface MenuView {
  title?: { text: string; look?: LinkLook };
  items: Array<{ kind: "item"; label: string; enabled: boolean; hint: string } | { kind: "separator" }>;
}
export class LinkEngine {
  constructor(options: { onEffects: (effects: LinkEffect[]) => void; clock?: LinkClock });
  /** A link was drawn, or drawn again on more lines. `lines` is how many lines of this message it covers. */
  seen(key: string, record: LinkRecord, lines: number): LinkEffect[];
  forget(keys: Iterable<string>): void;
  activate(key: string): LinkEffect[];
  openMenu(key: string): LinkEffect[];
  menu(key: string): MenuView | null;
  choose(key: string, item: number): LinkEffect[];
  view(key: string, pointer?: LinkPointer): LinkView | null;
}
```

Methods return the effects of the call. `onEffects` delivers effects that a timer causes (Task 9). Labels, titles and tooltips in a view are in their honest `"written"` form; hints are `describeAction` of the item.

- [ ] **Step 1: Write the failing tests.** Each builds an engine, calls `seen`, and checks returned effects and `view`:
  - *Action:* `send` gives `[{send, line}]` then `redraw`; `prompt` gives `fill`; `web` and `mail` give `open` with the target; `local` with nothing to do gives only `redraw`. Each of these makes `view().visited` true.
  - *The six steps:* a covered spoiler's first activation gives only `redraw` and `covered: false`, and the second runs the action. A disabled link gives `[]`; a disabled spoiler reveals and then gives `[]`. A selection link sends the callback (`stance defensive?selected=true`), not the bare command. A link with a menu runs the first item's action; a first item with `action: null` gives no `send`. A `local:` link with a menu gives `[{ kind: "menu" }]`. A link with a menu and a selection changes state and sends no callback.
  - *Selection:* in an exclusive group, activating B after A gives `redraw` naming both, `view(A).checked === false`, and only B's callback. `toggle: false` keeps a selected link selected and still sends `selected=true`. `exclusive: false` toggles alone. `selected: true` when printed shows as checked. A disabled selection link does not change.
  - *Menus:* `openMenu` on a covered spoiler reveals and gives no `menu`; on a disabled link gives `[]`; otherwise `[{ kind: "menu" }]`. `menu(key)` lists labels, separators, `enabled: false` for an item with no action, and the title. `choose(key, 1)` runs that item's action and marks the link visited; `choose` on a selection link sends no callback; `choose(key, 99)`, `choose` of a separator and `choose` of a grayed item give `[]`.
  - *Roles and Tab stops:* `link` for send, prompt, web and mail; `button` while covered; `radio` and `checkbox` with `checked`; `note` with `tabStop: false` for a `local:` link with nothing for a click to do, and `tabStop: true` once it has a menu, a selection, a covered spoiler or a visibility a click hides.
  - *Tooltip:* the game's tooltip when given; otherwise `describeAction`; with a menu, `"Send: look. Right-click for menu"`; a `local:` link with a menu, `"Click for menu"`; a covered spoiler, the game's tooltip or `"Click to reveal"`; a note with no tooltip, `""`. A tooltip holding `<b>` and U+202E comes back with the markup untouched and the control escaped.
  - *Looks (reading 13):* base style only; base then `any-link`; `hover` over `visited`; `disabled` over `hover`; `selected` over `visited`; `link` only while unvisited; hover with no hover style falls to `visited`; a state that sets only `color` keeps the base `bold`.
  - *Review Focus 4:* `activate`, `openMenu`, `menu`, `choose` and `view` on an unknown or forgotten key give `[]` or `null` and do not throw. After `forget` of one radio link, activating another in its group works and names only links the engine still holds.
- [ ] **Step 2: Run and see them fail.** Run: `cd packages/client && npx vitest run tests/link-engine.test.ts`.
- [ ] **Step 3: Implement** the engine without visibility. Follow the standard's *Activating a Link* in order.
- [ ] **Step 4: Run the package's suite.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(client): link engine for activation, selection, menus and looks"`.

### Task 9: The engine — visibility, the switch and closing

**Files:**
- Modify: `packages/client/src/link-engine.ts`
- Test: `packages/client/tests/link-engine-visibility.test.ts` (new)

**Interfaces:**
- Produces, on `LinkEngine`:

```ts
input(): LinkEffect[];       // the player sent a line from the input line
promptEnd(): LinkEffect[];   // the game ended a prompt with GA or EOR
output(): LinkEffect[];      // game text arrived
setEnabled(on: boolean): LinkEffect[];
close(): LinkEffect[];       // the connection closed
```

- [ ] **Step 1: Write the failing tests**, with a test clock whose timers the test fires:
  - *conceal:* shows when printed; `expire.prompt` hides at the **second** `promptEnd` after it was seen and not the first; `expire.input` hides at `input()`; activation with no delay returns `hide` at once; activation with `delay: 5000` returns no `hide`, and `onEffects` delivers it when the clock passes 5,000 ms; `wholeline: true` is carried on the effect; a hidden link gives `[]` to `activate`, has `hidden: true` and `tabStop: false`, and no later event hides it twice.
  - *reveal:* `seen` returns `hide` with `wholeline: false` (reading 12); the timer delivers `show` after `delay`; an `expire` event shows it sooner and the timer then does nothing; with neither a delay nor `expire`, `seen` returns no `hide`.
  - *reveal-then-conceal:* hidden when seen, shown as `reveal`, and hidden at once when activated; the action still runs.
  - *output:* with `expire.output` and `outputDelay: 500`, `output()` 200 ms after the link was seen does nothing, and `output()` 600 ms after the last output hides it.
  - *one line only:* `seen(key, record, 2)` ignores visibility; `seen(key, record, 1)` twice (a link continued in a later message) shows a hidden link and cancels its timer.
  - *the switch:* after `setEnabled(false)`, `activate`, `openMenu` and `choose` give `[]`, `view().tabStop` is `false` and `view().tooltip` is `""`, a covered spoiler still reveals and stays a Tab stop, and timers and events still hide and show. `setEnabled(true)` restores all of it. Both return `redraw` for every link held.
  - *closing (Review Focus 3):* `close()` returns `show` for every link still waiting to be shown, cancels every timer (firing the clock afterwards delivers nothing), and leaves links as with the switch off; `setEnabled(true)` after `close()` changes nothing; events after `close()` give `[]`.
  - *Review Focus 4:* a timer that fires after `forget` delivers nothing and does not throw.
- [ ] **Step 2: Run and see them fail.** Run: `cd packages/client && npx vitest run tests/link-engine-visibility.test.ts`.
- [ ] **Step 3: Implement.** The default clock uses `Date.now` and the global timers.
- [ ] **Step 4: Run the package's suite.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(client): link visibility, the links switch and closing"`.

### Task 10: Drawing linked text

**Files:**
- Modify: `packages/client/src/text-runs.ts`, `markdown-html.ts`, `markdown-transcript.ts`, `index.ts`
- Test: `packages/client/tests/text-runs.test.ts`, `markdown-html.test.ts`, `markdown-transcript.test.ts`

**Interfaces:**
- Consumes: `readLink`, `LinkContext` (Layer 1); `meta.links`, `meta.presets` (Task 7).
- Produces:

```ts
// text-runs.ts
export function renderTextRuns(lines: TextRun[][], links?: LinkTable): string;
// markdown-html.ts
export type LinkPolicy = "muddown" | "none" | "osc8";
export interface TelnetLinks {
  /** The key for a Markdown link, or null when its destination gives no record. */
  fromMarkdown(link: MarkdownLink): string | null;
  /** Whether an OSC 8 key has a record. */
  has(key: string): boolean;
}
export interface DrawerOptions { links: LinkPolicy; telnetLinks?: TelnetLinks; table?: TableHints }
// markdown-transcript.ts
export class MarkdownTranscript { constructor(options: { links: LinkPolicy; features?: ReadonlySet<LinkFeature> }) }
export interface MarkdownPart { /* existing */ links: LinkTable }   // every record drawn in this part, OSC 8 and Markdown
```

Linked text is wrapped as `<span class="osc-link" data-link="KEY">…</span>`; a Markdown link adds the class `md-link`. Markdown links get keys `md1`, `md2`, … counted by the transcript, which cannot collide with the stream's `l` keys.

- [ ] **Step 1: Write the failing tests.**
  - `text-runs.test.ts`: three runs, the first two with `link: "l1"` and different colours, with a table holding `l1`, give one `osc-link` span around both runs; a key with no record is not wrapped; with no table nothing is wrapped; a link over two lines gives one span on each; a key `x" onmouseover="alert(1)` is escaped in the attribute. No output contains `href` or `<a`.
  - `markdown-html.test.ts`, policy `"osc8"`: `[look](<send:look>)` gives an `osc-link md-link` span and no `a`; `[x](<cmd:drop all>)`, `[x](javascript:alert(1))` and `[x](telnet://h:1)` give the text `x` with no span; a link inside a code block is not made; spans carrying an OSC 8 key with a record are wrapped, and bold inside the link stays inside the one span; a task whose text holds a link gives the `.md-box` the same `data-link`; with `"none"` and `"muddown"` every existing test passes unchanged.
  - `markdown-transcript.test.ts`: with `features`, a part's `links` holds the record for `[look](<send:look>)`; a title becomes the tooltip (`[x](<send:x> "Tip")`) and a tooltip in the configuration takes its place; with `OSC_HYPERLINKS_TOOLTIP` left out the title is dropped; a destination with `?preset=danger` uses `meta.presets`, and the same destination in a later envelope with a different table uses that one (the design's minimum test); `meta.links` records for keys in `styles` appear in `links`; keys are `md1`, `md2` across parts.
- [ ] **Step 2: Run and see them fail.** Run: `cd packages/client && npx vitest run tests/text-runs.test.ts tests/markdown-html.test.ts tests/markdown-transcript.test.ts`.
- [ ] **Step 3: Implement.** `renderMarkdownMessage` keeps its signature and its default policy.
- [ ] **Step 4: Run the package's suite**, the Markdown vector suite included, and `npx turbo run build`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(client): draw links from telnet games as keyed spans"`.

### Task 11: A stub game that sends links, and the protocol suite

**Files:**
- Modify: `packages/harness/src/telnet-scripts.ts`, `packages/harness/src/index.ts`
- Create: `packages/e2e/protocol/telnet-links.test.ts`

**Interfaces:**
- Produces, from `@muddown/harness`:

```ts
/** An OSC 8 link: the opening sequence, the text, the end sequence. `config` is encoded with encodeURIComponent(JSON.stringify(…)). */
export function osc8(uri: string, text: string, config?: object): string;
export const OSC8_END: string;
export function osc8Open(uri: string, config?: object): string;
/** Negotiation that asks for the names given and expects each value back, then the steps. */
export function linksScript(steps: StubStep[], expected: Record<string, "0" | "1">): StubStep[];
```

- [ ] **Step 1: Write the failing protocol tests**, following `telnet-markdown.test.ts`: a session with every feature except `OSC_HYPERLINKS_GMCP` answers `"1"` for fourteen names and `"0"` for `OSC_HYPERLINKS_GMCP`; a session with no `links` answers `"0"` for all; `osc8("send:look", "look")` arrives as a terminal message whose run has a key and whose `meta.terminal.links` holds the record; `session.setLinks(false)` makes the stub receive the `INFO` subnegotiation (an `expect` step), and a link sent after it has no key; a Markdown message with `[look](<send:look>)` and a preset arrives with `meta.presets`.
- [ ] **Step 2: Run and see them fail.** Run: `npx turbo run test:e2e`.
- [ ] **Step 3: Implement the helpers.** All text is invented.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "test(harness,e2e): stub game scripts that send links"`.

---

## Layer 4 — The page (branch `links/connect`)

Every task here adds tests to `packages/e2e/browser/connect-links.spec.ts`, following `connect-markdown.spec.ts` (its `play` helper, with `linksScript`). Run them with `npx turbo run test:browser`.

The page's link code lives in `apps/website/src/lib/connect-links.ts`. It owns one `LinkEngine`, one tooltip element and one menu element, and listens on `#connect-output`. `connect.astro` calls it at five points: after a block is added (with the block and its link table), before blocks are trimmed, when the session reports a prompt end, when the player sends a line, and when the session closes. Its exact exports are the builder's choice.

### Task 12: Links that work

**Files:**
- Create: `apps/website/src/lib/connect-links.ts`, `packages/e2e/browser/connect-links.spec.ts`
- Modify: `apps/website/src/pages/connect.astro`, `apps/website/src/lib/connect.ts`, `apps/website/src/styles/global.css`

**Interfaces:**
- Consumes: `LinkEngine`, `renderTextRuns(lines, links)`, `MarkdownTranscript({ links: "osc8", features })`, `TelnetSession` `links` and `onPromptEnd`.
- Produces: `CONNECT_LINK_FEATURES` in `lib/connect.ts`: `LINK_FEATURES` without `OSC_HYPERLINKS_GMCP`.

- [ ] **Step 1: Write the failing browser tests.**
  - The stub's negotiation gets `"1"` for fourteen names and `"0"` for `OSC_HYPERLINKS_GMCP`.
  - A click on a `send:look` link makes the stub receive `look\r\n`; the page echoes `look`; pressing ArrowUp in the input line does not bring `look` back.
  - Enter and Space on a focused link do the same.
  - A `prompt:cast%20fireball` link puts `cast fireball` in the input line, focuses it, and sends nothing.
  - An `https://example.com/?a=1` link opens a popup (`page.waitForEvent("popup")`) whose opener is `null`; the game page does not navigate.
  - A Markdown link `[look](<send:look> "Look around")` works the same, and is underlined; an OSC 8 link with no style has the colour and decoration of the text around it.
  - A click on the box of a task whose text holds a `send:` link sends that command.
  - A link is exposed with the role `link` and the name of its text; `aria-describedby` or an equivalent gives `Send: look`.
  - Resting the pointer on a link shows the tooltip `Send: look`; focusing it by keyboard shows it too; Escape hides it; a game tooltip `<img src=x onerror=alert(1)>` shows as that text and adds no `img`.
  - **Review Focus 2, on the page:** after a message holding `javascript:`, `data:`, `cmd:drop all` and `telnet:` links (OSC 8 and Markdown), a `send:a%0Ab` link, and a link whose text is `<script>alert(1)</script>`, the output has no `a`, `script` or `img` element, no element with an `href` or an attribute starting with `on`, and none of those texts is a link.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** The session is created with `links: CONNECT_LINK_FEATURES`. Each `.osc-link` element is dressed from `engine.view`: `role`, `tabindex`, the look as checked inline styles, and ARIA state. A send goes through the page's existing send path and `echo`, without `history.push`. A web address opens with `window.open(url, "_blank", "noopener,noreferrer")`. A mail address is handed to the browser without navigating the game page away. The tooltip is one element with `role="tooltip"`, filled with `textContent`.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(website): links from telnet games on the connect page"`.

### Task 13: Menus, styles, spoilers and selection

**Files:**
- Modify: `apps/website/src/lib/connect-links.ts`, `apps/website/src/styles/global.css`, `packages/e2e/browser/connect-links.spec.ts`

- [ ] **Step 1: Write the failing browser tests.**
  - *Menu:* a right click on a link with `{"title":"A silver sword","menu":[{"Look":"send:look sword"},"-",{"Wield":"send:wield sword"},{"Target":"gmcp:X.Y"}]}` shows a `menu` with the title, two `menuitem`s, a separator and a disabled item; choosing *Wield* sends `wield sword`; a plain click sends `look sword`. Shift+F10 on the focused link opens the menu at the link, ArrowDown moves, Enter chooses, Escape closes and returns focus to the link. A right click outside any link shows no page menu. A `local:` link with a menu opens it on a plain click. A label `<b>x</b>` shows as that text.
  - *Styles:* `{"style":{"color":"#ff6600","bold":true,"underline":"dotted"}}` gives that computed colour, weight and decoration style; a `hover` style applies while the pointer is over the link and stops after; a `visited` style applies after a click; a link with no focus style shows the page's focus ring when focused by keyboard.
  - *Spoiler:* the text is not exposed to assistive technology and its computed colour equals its background until a click; the first click sends nothing; the second sends the command; the role is `button`, then `link`.
  - *Disabled:* a click sends nothing; `aria-disabled` is `true`; its tooltip still shows.
  - *Selection:* two links in an exclusive group are `radio`s; clicking the second makes the stub receive `stance aggressive?selected=true`, checks it and unchecks the first; a non-exclusive link is a `checkbox` that sends `selected=true` then `selected=false`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** The menu is one element with `role="menu"`, built with `textContent`. The page tells the engine's `view` about hover, press and focus and applies the look it returns. A long press of 500 ms on a touch pointer opens the menu.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(website): link menus, styles, spoilers and selection on the connect page"`.

### Task 14: Hiding, showing and scrollback

**Files:**
- Modify: `apps/website/src/lib/connect-links.ts`, `apps/website/src/pages/connect.astro`, `apps/website/src/styles/global.css`, `packages/e2e/browser/connect-links.spec.ts`

- [ ] **Step 1: Write the failing browser tests.**
  - A `{"visibility":{"action":"conceal","expire":{"prompt":true}}}` hint is visible after the prompt that ends its own output and hidden after the next `GA`; the text after it on the line has not moved (same bounding box before and after).
  - A `{"visibility":{"action":"reveal","delay":300}}` link is hidden at first and visible later, and `#connect-announce` then holds its text.
  - A click on a `{"visibility":{"action":"conceal","wholeline":true}}` link removes its line: the `.term-line` in terminal text, and the list item in a Markdown list.
  - Three hints that hide at one prompt give one announcement, `3 links hidden`.
  - A hidden link is not reachable with Tab.
  - `expire.input`: sending a line from the input line hides the hint.
  - **Review Focus 5:** after the stub sends more lines than `MAX_SCROLLBACK_LINES`, each with a link, the first link's element is gone and a click on the newest link still sends. A unit-level check that the engine holds no trimmed link belongs in `link-engine.test.ts` (`forget` then `view` is `null`), added here if Task 8 did not cover it.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** A hidden link gets `visibility: hidden`, `aria-hidden` and no Tab stop. `wholeline` removes the closest `.term-line`, or in a Markdown block the closest paragraph, list item, table row or heading. The page calls `engine.forget` with the keys of every block it trims, `engine.output()` for every message, `engine.promptEnd()` from `onPromptEnd`, and `engine.input()` when the player sends from the input line.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(website): timed and dismissable links on the connect page"`.

### Task 15: Tab, the switch, closing, and the features page

**Files:**
- Modify: `apps/website/src/lib/connect-links.ts`, `apps/website/src/pages/connect.astro`, `apps/website/src/styles/global.css`, `apps/website/src/pages/features.astro`, `packages/e2e/browser/connect-links.spec.ts`

- [ ] **Step 1: Write the failing browser tests.**
  - *Tab:* with three links and a folding section in the output, Shift+Tab from the input line focuses the newest stop; Tab moves to the next and wraps from the last to the first, and `#connect-announce` then says the list wrapped; Shift+Tab wraps the other way; the section's summary is a stop in the same order; a link inside a folded section is skipped and is a stop once the section is opened; Escape focuses the input line; typing `x` on a focused link focuses the input line with `x` in it. Tab from *Disconnect* reaches the output once and then, with Escape, the input line.
  - *The switch:* a button named *Links* with `aria-pressed="true"` sits beside *Disconnect*. Pressing it makes the stub receive `INFO` with `"0"` for every name it asked about. A link already on screen then sends nothing when clicked, is not a Tab stop and keeps its colour; a link sent afterwards is plain text; a covered spoiler can still be revealed. Pressing it again sends `INFO` with the earlier values and the first link works. A reload starts with links on.
  - *Closing (Review Focus 3):* after the stub disconnects, a click on a link sends nothing and opens nothing, a link that was waiting to be shown is visible, and no link is a Tab stop. A link left open by the game when it disconnects does not make later page notices links.
  - *Markdown link under links off:* `[look](<send:look>)` sent while links are off shows `look` as plain text.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** Links and summaries inside the output take `tabindex="-1"` and the output keeps its one Tab stop; the page moves focus itself on Tab and Shift+Tab inside the output. The page's help text beside the output says that Escape returns to the input line. The *Links* button calls `session.setLinks` and `engine.setEnabled`. A new session starts with links on and a new engine. Add one entry to `features.astro` for links from telnet games, in the wording of the entries around it.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "feat(website): keyboard use of links, the Links switch, and links after a disconnect"`.

---

## Layer 5 — Documents and the demonstration (branch `links/docs`)

### Task 16: The skill, agent instructions, project plan and a demonstration script

**Files:**
- Modify: `.github/skills/telnet-client/SKILL.md`, `AGENTS.md`, `PROJECT_PLAN.md`, `packages/harness/src/telnet-scripts.ts`, `packages/harness/src/cli.ts`, `.github/skills/e2e-harness/SKILL.md`
- Test: the harness package's existing CLI tests, plus one for the new command

- [ ] **Step 1: Write a failing test** that `muddown-harness stub --script links` starts a stub that plays `linksDemoScript()` and prints its `ws://` address, following how the CLI's `relay` command is tested.
- [ ] **Step 2: Implement `linksDemoScript()`**: one invented room that sends one of every kind of link (each scheme, each configuration member, a preset, short names, a menu with a title, a radio group, a checklist, a spoiler, each visibility action, and one hostile link of each kind in Review Focus 2), each on a line that says what it is. Add the `stub` command to the CLI.
- [ ] **Step 3: Update the documents.** The `telnet-client` skill gains: the link flow from sequence to click, the engine's rules, the security rules and how each is met, the *Readings of the standard* above, and how to try the demonstration script on `/connect`. `AGENTS.md`: the package table rows for `telnet` and `client`, and the skill table. `PROJECT_PLAN.md`: tick project 3 with a summary in the style of project 2's, and what is deferred (`gmcp:` to project 4, the other clients to project 6). The `e2e-harness` skill gains the `stub` command.
- [ ] **Step 4: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -s -m "docs: links from telnet games in the skills, agent instructions and project plan"`.

### Task 17: Shipping (owner-gated)

Every step here needs the owner's go-ahead; none is run by an implementer on its own.

- [ ] **Step 1: Review each layer before the first push.** Run `/pr-review-toolkit:review-pr` on each branch, bottom to top, scoped to its own diff (`<parent>..<branch>`). Fix findings on the layer that introduced them, then `gh stack rebase --upstack`.
- [ ] **Step 2: Check the page by hand.** Run the demonstration script and go through it on `/connect` with the mouse, with the keyboard alone, and with a screen reader if one is at hand. Report what was seen. Offer the owner a session against StickMUD's test server through the stand-in relay; it is theirs to run or decline.
- [ ] **Step 3: Ask the owner, then push and open the stack** (`stacked-prs` skill, Workflow B): `gh stack init` with the five branches bottom to top (`links/records` was created from `links/design`, so the design, this plan and the standard's text ride in the bottom pull request), `gh stack push --remote origin`, `gh stack submit --auto --open --remote origin`; fix titles and bodies with `gh pr edit`.
- [ ] **Step 4: Run `/code-review:code-review <PR>`** on each pull request, bottom to top.
- [ ] **Step 5: Give the owner the lists:** the design's calls, this plan's *Readings of the standard*, and the questions for the standard, with anything the build added.
- [ ] **Step 6: After the whole stack merges,** run the `wiki-sync` subagent and update the pages it names, then delete this plan's workspace.
