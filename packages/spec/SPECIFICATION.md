# MUDdown Specification

**Version**: 0.3.0-draft  
**Status**: Draft  
**Date**: 2026-12-12

## 1. Introduction

MUDdown is an extended Markdown format for describing interactive text-based game worlds. It is designed to be:

1. **Human-readable** as plain text
2. **Machine-parseable** for game clients and AI agents
3. **Built on a Markdown standard**: the Markdown Text dialect, based on CommonMark and GitHub Flavored Markdown and read one line at a time
4. **Accessible** to screenreaders without transformation

MUDdown's Markdown is the dialect defined by the *Markdown Text for MUDs* standard, version 1, with MUDdown's container blocks (§3), game link schemes (§4) and metadata block (§5) added. The dialect is CommonMark with the tables, strikethrough and task lists of GitHub Flavored Markdown, read one line at a time. A pinned copy of the standard, with its test vectors, lives in `packages/spec/standards/markdown-text/`. Where this specification and the standard differ on how a line of Markdown reads, the standard governs.

A stock Markdown renderer with line breaks turned on shows most of a MUDdown document as a MUDdown client does; §1.1 lists where they part. MUDdown-aware clients read it by the dialect's rules and unlock interactive features: clickable commands, structured game state, and semantic understanding of rooms, NPCs, items, and events.

### 1.1 Writing Markdown Text

The standard's rules are the reference. What a writer most needs to know:

- **Every newline is a line break.** Each line is read on its own, so two lines of text are two paragraphs, shown one under the other. Write each paragraph on one line, with a blank line between paragraphs, and a stock renderer shows the same. Emphasis, a code span or a link that is not closed on the line that opens it is shown as typed.
- **What is left out.** Raw HTML (apart from the `<details>`, `<details open>`, `<summary>` and `</details>` lines of a collapsible section), entities, setext headings, code blocks made by indenting, and reference-style links and link definitions. A client shows each as typed.
- **Where it differs from a stock parser.** There is no lazy continuation: a line after a list item or a quoted line joins it only if it is indented to the item's text or marked as quoted. Every table row starts with `|`, and a line of text straight after a table is a paragraph, not another row. A line of text followed by `---` is a paragraph and a rule, not a heading. The standard's section "Differences from a Stock Parser" lists every case, with the test vectors that show it.
- **As in CommonMark and GitHub Flavored Markdown**, a table needs its delimiter row under the header row, and a link destination ends at the first space, so a game link whose target holds a space is written between angle brackets (§4).
- **Text whose columns line up**, such as a map, goes in a fenced code block (§3.7).

The `:::` fence lines of container blocks and the metadata block at the top of a document are MUDdown's own. The lines between them are Markdown Text.

## 2. Design Principles

- **Text is the truth**: The Markdown source is the canonical representation. Visual rendering is a presentation layer.
- **Progressive enhancement**: A client that reads the Markdown Text dialect and nothing more is a valid MUDdown client (§10). Richer clients add interactivity.
- **Semantic over decorative**: Use structure (headings, lists, attributes) rather than visual styling to convey meaning.
- **AI-legible**: All game constructs are expressible as structured data that LLMs and tool-calling agents can parse and act on.

## 3. Container Blocks

MUDdown uses fenced container blocks (inspired by markdown-it-container and GFM admonitions) to denote game constructs. A container block starts with `:::type{attributes}` and ends with `:::`.

### 3.1 Room Block

```markdown
:::room{id="iron-gate" region="northkeep" lighting="dim" visited=true}
# The Iron Gate

A massive portcullis of blackened iron bars the passage north. The mechanism is **rusted**, but [fresh oil glistens on the gears](<cmd:examine gears>).

## Exits
- [North](go:north) *(blocked)*
- [South](go:south) — Courtyard
- [Up](go:up) — Guard tower

## Present
- [@Tharion](player:tharion) is here, studying the mechanism.
- A [sleeping guard](npc:guard-7) slumps against the wall.

## Items
- A [rusty key](item:rusty-key) lies in the dust.
:::
```

**Required attributes**: `id`  
**Optional attributes**: `region`, `lighting`, `visited`, `terrain`, `tags`

**Conventional sections** (H2 headings inside the block):
| Section | Purpose |
|---------|---------|
| Exits | Available movement directions |
| Present | Players and NPCs in the room |
| Items | Objects that can be interacted with |

### 3.2 NPC Block

```markdown
:::npc{id="guard-7" name="Town Guard" disposition="neutral" hp=30 max-hp=30}
A stocky dwarf in dented chainmail. He appears to be sleeping off last night's ale.

## Dialogue
- [Ask about the gate](<cmd:ask guard about gate>)
- [Wake him up](<cmd:wake guard>)

## Inventory
- Iron shortsword
- 3 copper coins
:::
```

### 3.3 Item Block

```markdown
:::item{id="rusty-key" name="Rusty Key" weight=0.1 rarity="common"}
A small iron key, orange with rust. It might still turn a lock.

## Properties
- **Type**: Key
- **Condition**: Poor
- **Fits**: [Iron Gate lock](item:iron-gate-lock)
:::
```

### 3.4 Combat Block

```markdown
:::combat{round=3 initiative="player:tharion,npc:guard-7"}
## Round 3

**@Tharion** swings a longsword at the **Town Guard**...
*Roll: 14 + 3 = 17 vs AC 15* — **Hit!**
Damage: 8 slashing → Guard HP: 22/30

The **Town Guard** retaliates with an iron shortsword...
*Roll: 7 + 2 = 9 vs AC 16* — **Miss!**
:::
```

### 3.5 Dialogue Block

```markdown
:::dialogue{npc="guard-7" mood="groggy"}
> "Wha—? Who goes there?"

The guard blinks and reaches for his sword.

## Responses
- ["I'm a friend."](<cmd:say I'm a friend>) — *Persuasion DC 12*
- ["None of your business."](<cmd:say None of your business>) — *Intimidation DC 15*
- [Attack](<cmd:attack guard>)
:::
```

### 3.6 System Block

```markdown
:::system{type="notification"}
**Server**: Welcome to *Northkeep*. Type `help` for a list of commands.
:::
```

A world-scope broadcast (visible to every connected session and any subscribed external feed):

```markdown
:::system{type="notification" scope="world"}
**Server**: rebooting in 5 minutes.
:::
```

**Optional attributes**: `type`, `scope`

The `scope` attribute identifies the audience of the message and lets transports route it independently of its envelope `type`. The two are orthogonal: envelope `type` identifies the message category (`system` here, vs. `room`/`combat`/`dialogue`/`narrative`), while the container block's `scope` attribute controls audience routing within that category.

| Value | Audience | Examples |
|-------|----------|----------|
| `player` (default) | The single recipient session | `welcome`, `inventory`, `who`, `help`, `hint`, command output, error notifications |
| `world` | Every connected session, plus any subscribed external feed (Discord channel, IRC bridge, web feed) | Server boot/reboot, scheduled downtime, public quest completions, world-state announcements |

A system block with `scope="world"` MUST contain only information that is safe to share publicly; private gameplay (combat results, room narrative, OOC tells) MUST NOT use `scope="world"`. Ambiguous categories — login/logout notices, achievement announcements, level-up banners, death notices — sit between the two and are not normatively classified here; implementers SHOULD decide per-game policy and document it, then mark the resulting envelopes accordingly.

Transports that bridge to multi-user channels (e.g. a Discord server-wide feed channel) MUST publish only `scope="world"` envelopes to shared channels and MUST NOT publish `scope="player"` content to a shared channel without explicit per-channel opt-in. Clients that have no concept of a shared channel MAY render `scope="world"` and `scope="player"` identically; clients that do distinguish them SHOULD render `scope="world"` messages with a visible broadcast indicator (icon, badge, color, or prefix) so users can tell a global announcement from a per-player notification at a glance.

Unknown `scope` values MUST be treated as `player` so a forward-compatible client never accidentally broadcasts.

### 3.7 Map Block

````markdown
:::map{region="northkeep" format="ascii"}
```
     [Guard Tower]
          |
    [Courtyard] -- [Stables]
          |
   >[Iron Gate]<
          |
     [North Road]
```
:::
````

## 4. Interactive Links

MUDdown extends Markdown link syntax to encode game commands. The URL scheme determines the action type.

| Scheme | Purpose | Example |
|--------|---------|---------|
| `cmd:` | Execute arbitrary command | `[open chest](<cmd:open chest>)` |
| `go:` | Move in a direction | `[North](go:north)` |
| `item:` | Reference an item | `[Rusty Key](item:rusty-key)` |
| `npc:` | Reference an NPC | `[sleeping guard](npc:guard-7)` |
| `player:` | Reference a player | `[@Tharion](player:tharion)` |
| `help:` | Open help topic | `[combat basics](help:combat)` |
| `url:` | External hyperlink | `[wiki](url:https://muddown.com/wiki)` |

Links without a recognized scheme are treated as standard Markdown links.

A destination ends at the first space, so a target that holds a space MUST be written between angle brackets: `[open chest](<cmd:open chest>)`. Written without them, it is not the link meant: usually the whole link is shown as typed, and when the rest is in quotes, as in the target `cmd:say "hello"`, it is a link to `cmd:say` with the title "hello". A bare destination also ends at a `)` its parentheses do not balance, so `[wink](cmd:emote;))` is the link "wink" to `cmd:emote;`, followed by a stray `)`. A target whose parentheses do not balance MUST be written between angle brackets, and one whose parentheses balance SHOULD be. Any other target MAY be written either way: `[North](go:north)` and `[North](<go:north>)` are the same link. In both forms the target is taken as written once backslash escapes are removed, with no percent-decoding. A server MUST NOT put `<`, `>`, a backslash or a line break in a target.

### 4.1 Player Mentions

Players are referenced with the `@` prefix in display text: `[@Username](player:username)`. Clients SHOULD highlight mentions of the current player.

## 5. Metadata Block

A YAML frontmatter block at the top of a MUDdown document provides machine-readable metadata:

```markdown
---
muddown: 0.3.0
server: Northkeep
region: northkeep
timestamp: 2026-03-27T10:30:00Z
message-type: room-enter
---
```

## 6. Wire Protocol

MUDdown messages are transmitted over WebSocket as JSON envelopes containing MUDdown content. There are four exceptions:

- An `update` envelope (§6.2.2) has an empty `muddown` and is applied, not rendered.
- A command acknowledgement (§6.4) is a `system` envelope with an empty `muddown`, and is not rendered.
- A `narrative` envelope whose `muddown` is empty holds one blank line of its message (§6.2.1).
- A `terminal` envelope's `muddown` is a fenced fallback for its text (§6.5).

```json
{
  "v": 1,
  "id": "msg-uuid",
  "type": "room",
  "timestamp": "2026-03-27T10:30:00Z",
  "muddown": ":::room{id=\"iron-gate\"}\n# The Iron Gate\n...\n:::",
  "meta": {
    "room_id": "iron-gate",
    "region": "northkeep"
  }
}
```

### 6.1 Client-to-Server Messages

```json
{
  "v": 1,
  "id": "cmd-uuid",
  "type": "command",
  "timestamp": "2026-03-27T10:30:01Z",
  "command": "go north",
  "args": ["north"]
}
```

### 6.2 Message Types

| Type | Direction | Description |
|------|-----------|-------------|
| `room` | S→C | Room description |
| `combat` | S→C | Combat round update |
| `dialogue` | S→C | NPC dialogue |
| `system` | S→C | Server notifications. The block's `scope` attribute (see §3.6) determines the audience: `player` (default, single recipient) or `world` (broadcast-eligible). |
| `narrative` | S→C | Freeform story text |
| `update` | S→C | A change to the mark or task boxes of a message already shown (§6.2.2) |
| `terminal` | S→C | Text from a game that does not send MUDdown, carried literally (§6.5) |
| `command` | C→S | Player command |
| `input` | C→S | Dialogue/prompt response |
| `ping`/`pong` | Both | Keepalive |

A client ignores an envelope whose `type` it does not know, as it ignores `meta` keys it does not recognise (§6.4).

#### 6.2.1 Marks, Table Hints and Message Parts

An envelope of type `room`, `combat`, `dialogue`, `system` or `narrative` MAY carry the `meta` keys below. They carry what the Markdown Text standard lets a game say about a message beside its text. A client that plays a telnet game turns each Markdown message the game sends into a `narrative` envelope that uses them.

The Markdown in such an envelope comes from a third party, the telnet game, and is read as Markdown Text only. A client MUST NOT act on container fence lines or game link schemes in it: a `:::` line is a paragraph, and a Markdown link whose destination is a game link scheme is drawn as its text.

```json
{
  "v": 1,
  "id": "msg-uuid",
  "type": "narrative",
  "timestamp": "2026-03-27T10:30:02Z",
  "muddown": "| | |\n|:--|--:|\n| Strength | 18 |\n| Dexterity | 14 |",
  "meta": {
    "mark": "info",
    "table": { "stripes": "rows", "rowHeaders": true },
    "styles": [[], [], [{ "start": 2, "length": 8, "style": { "fg": { "kind": "palette", "index": 3 } } }], []]
  }
}
```

| `meta` key | Type | Meaning |
|------------|------|---------|
| `mark` | string | One of `neutral`, `ok`, `info`, `warn`, `error` and `busy`, or a colour as six hexadecimal digits such as `ff8800`. A client that draws marks shows one beside the message's first line, with a colour and a spoken name of its own for each named value. |
| `table` | object | Hints for every table in the message. `grid`: `none`, `rows`, `cols` or `all` (lines between rows, between columns, both, or none). `stripes`: `none` or `rows` (every second row below the header is shaded). `rowHeaders`: `true` (the first cell of each row below the header names its row). |
| `styles` | array | One array for each line of this envelope's `muddown` (the text split at each `\n`), in order, of the ranges of that line that carry colour or an OSC 8 link key (`style.link`, a key into `links`): `{ "start", "length", "style" }`, counted in UTF-16 code units. `style` is as in §6.5. |
| `continues` | string | The `id` of the first envelope of the message this envelope carries on. |
| `links` | object | A table from a key to a link record, for the keys in this envelope's `styles` (see §6.5 for a record). A key with no entry is not a link. |
| `presets` | object | The presets, by name, in force for the Markdown links in this envelope's `muddown`, as the OSC 8 standard defines them. A message whose lines are read under different presets is sent as separate envelopes. |

- A mark, table hints and updates (§6.2.2) are optional for a client. A client ignores what it does not support, including a mark value it does not know, and shows the message as it would without it.
- A server MUST NOT rely on a mark alone to say something (§8). What a mark says is also in the message's text.
- `styles` belongs to the envelope that carries it: each part of a message has its own array for its own lines. If the number of arrays differs from the number of lines in the envelope's `muddown`, a client ignores `styles` for that envelope. An empty `muddown` is one empty line.
- Colour and style in `styles` are decoration only, as in §6.5. A style's `link` is a key into `links`; a key with no entry is not a link. A client MAY make a link only from a record in `links`, or from a destination it reads under the rules of the OSC 8 standard. It MUST NOT read a telnet game's destination as a MUDdown game link scheme (§4). A client that receives `links` or `presets` over a network MUST check them as it would check a URI before it acts on them.
- `grid` and `stripes` are hints: a client MAY follow them, ignore them, or let the player overrule them. A client SHOULD pass `rowHeaders` on to assistive technology.
- `busy` MAY be animated, and MUST NOT be when the player's system asks for reduced motion.

**Message parts.** The lines of a message that arrive together are sent as one envelope. Lines that arrive later are sent as further envelopes whose `continues` names the first.

- The mark and table hints travel on the first envelope only.
- Lists, code blocks and sections open at the end of one part stay open in the next.
- A table does not continue across a prompt. When a prompt (§6.5) is shown between two parts, a table open at the end of the first part ends there.
- A message that opens and closes with no lines produces no envelope.
- Every envelope of a message holds at least one line. A part that is one blank line has an empty `muddown`, and a client reads it as a blank line: it can end a table.

#### 6.2.2 Updates

An `update` envelope changes the mark or the task boxes of a message already shown.

```json
{
  "v": 1,
  "id": "msg-uuid",
  "type": "update",
  "timestamp": "2026-03-27T10:31:15Z",
  "muddown": "",
  "meta": {
    "update": { "target": "first-msg-uuid", "mark": "ok", "check": [2] }
  }
}
```

| `meta.update` key | Type | Meaning |
|-------------------|------|---------|
| `target` | string | The `id` of the first envelope of the message to change |
| `mark` | string | A new mark, with the values of `meta.mark` (§6.2.1), or `none` to remove the mark |
| `check` | array of integers | Tasks that become done |
| `uncheck` | array of integers | Tasks that become not yet done |

- An update never carries text. Its `muddown` is always empty, and it is applied, not rendered. Only the mark and the task boxes change; a task's text and its place in the list stay as sent.
- `check` and `uncheck` count the message's tasks from 1, in the order they were sent, across all its parts. Every task counts, including a nested task, a numbered one, and one inside a block quote or a folded section. A line the dialect does not read as a task does not count, such as `- [ ]` with no text after it.
- A client ignores an update whose `target` it does not know or no longer keeps. It ignores a task number the message does not have, a task named in both `check` and `uncheck`, and a mark value it does not know, and applies the rest of the update.
- Updates are optional for a client. A client that draws marks MUST apply an update's `mark`, so that a server can rely on a `busy` mark being resolved wherever it is shown. A client that applies updates applies `check` and `uncheck` wherever it shows the task. A client that shows a task's `[ ]` as literal text need not.
- A client MUST NOT change a task's box on its own, for example when the player clicks it. The box changes when an update says so.

### 6.3 Endpoints

A MUDdown server MAY expose the following WebSocket endpoints on its
HTTP listener:

| Path | Direction | Auth | Description |
|------|-----------|------|-------------|
| `/` (or `/?ticket=…`) | Both | Required (single-use ticket) | Authenticated gameplay channel. The full envelope set in §6.2 flows here. |
| `/feed` | S→C only | None (read-only) | Optional public feed. The server MUST emit only `:::system{scope="world"}` envelopes (§3.6) on this endpoint. Inbound data frames from a `/feed` client are a protocol violation; the server SHOULD close such connections with WebSocket close code `1003` (Unsupported Data). |

Servers exposing `/feed` SHOULD apply per-IP and global concurrent-connection
caps and a periodic ping/pong keepalive, since the endpoint is unauthenticated
and otherwise vulnerable to socket-exhaustion DoS. Multi-user transports that
subscribe to `/feed` (Discord bridge, IRC bridge, etc.) MUST re-validate
`scope="world"` on every received envelope rather than trust the endpoint
contract alone.

#### Transport Security

Production servers MUST expose both endpoints over TLS (`wss://`). Plain `ws://`
is permitted for local development only and MUST NOT be used in production:
the gameplay endpoint carries authentication tickets and command input, and
`/feed` carries unsigned world events that downstream bridges may republish.

#### 6.3.1 Single-Use Ticket Authentication

The gameplay endpoint authenticates each WebSocket upgrade with a single-use
ticket because browsers cannot attach `Authorization` headers to the upgrade
request. The flow is:

1. **Acquire.** The client first establishes an authenticated HTTPS session
   (cookie or bearer token) via the server's normal auth flow, then issues
   `GET /auth/ws-ticket`. The server SHOULD rate-limit this endpoint per
   account.
2. **Format.** A ticket is an opaque server-generated string with at least 122
   bits of entropy (e.g. a UUIDv4 or equivalent CSPRNG token). Clients MUST
   treat it as opaque.
3. **Expiry.** Tickets MUST expire within a short window (RECOMMENDED 60
   seconds) and the server MUST reject expired tickets.
4. **Single use.** The server MUST consume the ticket atomically on the
   WebSocket upgrade — successful or not — so it cannot be replayed. Reuse
   MUST be rejected.
5. **Validation.** On the upgrade request the server reads the ticket from
   the `?ticket=…` query parameter, verifies it exists, has not expired, and
   matches the character bound at issuance. Invalid, expired, missing, or
   already-consumed tickets MUST cause the upgrade to fail (HTTP 401) or, if
   the upgrade has already completed, the WebSocket to close with code
   `4401` (or `1008` Policy Violation).
6. **Post-consumption.** Once consumed, the WebSocket connection is the
   authenticated session — no per-frame re-auth is required for its
   lifetime. Closing the WebSocket ends the gameplay session; reconnecting
   requires a fresh ticket.

`/feed` is exempt from this scheme: it is unauthenticated read-only and any
inbound data frame from a `/feed` client is a protocol violation that the
server MUST close with WebSocket close code `1003` (Unsupported Data) as
specified in the table above.

**Anonymous guest session.** A session whose ticket binds the connection to
no *persistent character ID*. The ticket MAY carry an ephemeral session
identifier (used for rate-limiting and journal correlation) but that
identifier is scoped to a single WebSocket lifetime and is discarded when
the connection closes. Servers MUST distinguish at ticket-issuance time
between (a) a persistent character ID — a stable handle that survives
disconnects and identifies the same player across sessions — and (b) an
ephemeral guest session ID. Guest sessions do not participate in the
concurrent-session policy of §6.3.3: they MUST NOT displace any other
session and MUST NOT receive close code `4002`. Subsequent sections refer
to this definition when they say "anonymous guest session" or "guest".

#### 6.3.2 DoS Mitigations

Both endpoints SHOULD implement defense-in-depth controls. The values below
are interoperable defaults — implementations MAY tune them but SHOULD stay
within the same order of magnitude so clients written against one server
behave reasonably on another.

**`/feed` (unauthenticated):**

- *Per-IP concurrent-connection cap:* RECOMMENDED 8. Reject excess upgrades
  with WebSocket close code `1013` (Try Again Later).
- *Global concurrent-connection cap:* RECOMMENDED 100 (tune for capacity).
  Reject excess upgrades with `1013`.
- *Cap value `0` or negative:* SHOULD be interpreted as "no limit" so an
  accidental misconfiguration does not deny all traffic.
- *Server→client ping interval:* RECOMMENDED 30 s (range 30–60 s).
- *Client pong timeout:* RECOMMENDED 90 s (3× ping interval). After 2
  consecutive missed pongs the server SHOULD close with `1011` and reclaim
  the slot.
- *Inbound data frame:* protocol violation; close with `1003` per §6.3.

**`/` (authenticated gameplay):**

- *Per-session command throughput:* RECOMMENDED token-bucket of **burst 20,
  refill 5 commands/s**. Excess `command` and `input` envelopes SHOULD be
  dropped with a `:::system{type="warning"}` envelope rather than closing
  the connection — a player smashing keys should not be disconnected.
- *Backpressure:* if the outbound buffer for a session exceeds an
  implementation-defined high-water mark, the server SHOULD pause command
  processing for that session until the buffer drains, and MAY close with
  `1009` (Message Too Big) or `1011` if the client never reads.
- *Circuit breaker for downstream services* (LLM hint generation, database,
  external APIs): on repeated failure the server SHOULD short-circuit to a
  static fallback rather than queue requests indefinitely.
- *Ticket-issuance rate limit:* `GET /auth/ws-ticket` SHOULD be rate-limited
  per account (RECOMMENDED 5 tickets / 60 s).

These defaults match a single-server deployment of a few hundred concurrent
players. Servers operating at larger scale or behind an L7 load balancer
SHOULD enforce caps at both layers.

#### 6.3.3 Session Lifecycle Close Codes

In addition to the standard WebSocket close codes referenced above, MUDdown
defines the following close codes in the application range (4000–4999) for
gameplay-session lifecycle events on the `/` endpoint. Conformant clients
MUST recognize these codes on `WebSocket.onclose` and behave as specified.

| Code | Name | Direction | Client behavior |
|------|------|-----------|------------------|
| `4001` | `WS_CLOSE_QUIT` | S→C | Player explicitly quit (`quit` command). Client MUST NOT auto-reconnect. |
| `4002` | `WS_CLOSE_DISPLACED` | S→C | The server bound the player's character to a *different* connection (see concurrent-session policy below). Client MUST NOT automatically attempt to reconnect; any subsequent reconnect MUST obtain a fresh ws-ticket per §6.3.1. Client SHOULD display the accompanying notice as a persistent, user-dismissible message (shown until the user acknowledges or navigates away) rather than a transient toast, so the player understands why the session ended. Client MAY re-issue `connect()` with a fresh ticket if the user explicitly chooses to reclaim. |

**Concurrent-session policy.** A character (identified by its persistent
character ID) MUST be bound to at most one active WebSocket on a given
server. When a new connection authenticates with a character ID that is
already bound to an existing connection, the server:

1. SHOULD persist the existing session's mutable state (current room,
   inventory, HP, etc.) before evicting it.
2. MUST send the existing connection a final
   `:::system{type="notification" scope="player"}` envelope explaining the
   displacement before closing the WebSocket, so the player sees a reason
   rather than a silent drop. The send is best-effort: if the transport
   has already failed (the underlying socket is no longer writable) the
   server MAY skip step 2 and proceed directly to step 3, but it MUST NOT
   omit the notice for any other reason.
3. MUST close the existing connection with code `4002`
   (`WS_CLOSE_DISPLACED`).
4. MUST bind the character to the new connection.

Servers MAY instead reject the *new* connection (e.g. with `4002` to the
new connection and a notice to the existing one) if their policy is
"first-in wins" rather than "last-in wins"; the displacement code carries
the same semantics in either direction. The "last-in wins" pattern is
RECOMMENDED because it lets a player recover from a stuck client (e.g. a
crashed terminal that the server still sees as connected) by simply
logging in again.

**Client guidance for `4002`.** Because the same code is sent under both
policies, the client cannot tell from the close code alone whether *its*
session was the displaced one or whether it was rejected at login. The
distinguishing signal is which connection lifecycle phase the close
arrives in:

- *Close arrives on a previously-open session* (i.e. after `onOpen` has
  fired): the server is "last-in wins" and another client just took the
  character. Surface a notice such as "Your character was claimed by
  another connection" and do **not** auto-reconnect — auto-reconnecting
  would race the new client and ping-pong the character. The user MAY
  reclaim the session by an explicit action (e.g. a "Reconnect" button
  that re-issues `connect()` with a fresh ticket).
- *Close arrives during the initial handshake* (before any gameplay
  envelopes are received): the server is "first-in wins" and refused this
  login because the character is already in use elsewhere. Surface a
  notice such as "This character is already logged in from another
  client" and do **not** retry automatically. The user MAY retry after
  ending the other session.

In both cases the client MUST NOT treat `4002` as a transient failure
eligible for the standard reconnect-with-backoff path.

Anonymous guest sessions (as defined in §6.3.1) are exempt — guests
do not displace each other and MUST NOT receive `4002`.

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

**Connection readiness.** The last envelope of the connect burst, the envelopes the server sends synchronously when a connection opens (welcome, room, inventory state), carries `meta.ready: true`. Output produced later (deferred narrative, error notices from deferred work, other players' actions) MAY arrive after it. A client MAY wait for it before sending its first command.

Clients MUST ignore `meta` keys they do not recognise, and MUST NOT render an envelope whose `muddown` is empty. A `narrative` envelope is the exception: a client reads its empty `muddown` as one blank line of its message (§6.2.1).

### 6.5 Terminal Text

A `terminal` envelope carries text from a game that does not send MUDdown, such as a telnet game a client reaches through a relay. The text is carried as data, with its colours beside it, and is never written into MUDdown markup, so nothing in it can close a block or become a MUDdown game link. A client makes a link only from the records in `links`.

```json
{
  "v": 1,
  "id": "msg-uuid",
  "type": "terminal",
  "timestamp": "2026-03-27T10:30:03Z",
  "muddown": "```\nThe Iron Gate\nObvious exits: north, south\n```",
  "meta": {
    "terminal": {
      "lines": [
        [{ "text": "The Iron Gate", "style": { "fg": { "kind": "palette", "index": 3 }, "bold": true } }],
        [{ "text": "Obvious exits: north, south" }]
      ]
    }
  }
}
```

| `meta.terminal` key | Type | Meaning |
|---------------------|------|---------|
| `lines` | array | The lines, in order. Each line is an array of runs `{ "text", "style" }`, where `style` is optional. |
| `prompt` | `true` | The envelope is a prompt: a single line that has no line end yet. |
| `replaces` | string | The `id` of an earlier prompt envelope this one takes the place of. |
| `links` | object | A table from a key to a link record, holding only the keys that the runs of this envelope hold. |

A `style` MAY hold `fg` and `bg`, each a colour (`{ "kind": "palette", "index": 0–255 }` or `{ "kind": "rgb", "r", "g", "b" }`); `true` for any of `bold`, `faint`, `italic`, `underline`, `strike`, `overline` and `inverse`; and `link`, the key of the OSC 8 hyperlink that covers the text. A key has an entry in `links` when the client can make a link of it; a key with no entry is not a link.

A link record is `{ "action", "config" }`. `action` is `{ "kind": "send", "command" }`, `{ "kind": "prompt", "text" }`, `{ "kind": "local" }`, `{ "kind": "web", "url" }` or `{ "kind": "mail", "url" }`, for the destinations `send:`, `prompt:`, `local:`, web addresses and `mailto:`. `config` is optional and holds what the link's parameters and presets say, as the OSC 8 standard (`packages/spec/standards/osc8-hyperlinks/osc8-hyperlinks.mediawiki`) defines them: `style`, `tooltip`, `menu`, `title`, `visibility`, `spoiler`, `disabled` and `selection`.

```json
"links": { "l1": { "action": { "kind": "send", "command": "look north" }, "config": { "tooltip": "Look north" } } }
```

- `muddown` holds the same text as a fenced code block, so that it is always valid, literal Markdown. The fence is a run of backticks, at least three long and longer than any run of backticks in the text. `muddown` is the opening fence, a newline, the text of the lines (each line's runs joined, the lines joined with `\n`), a newline, and the closing fence, with no newline after it. An envelope whose `lines` is empty has one empty line between the fences. A client that reads `meta.terminal` renders from it; `muddown` is a fallback for one that does not.
- The text is literal. A client MUST NOT read markup, container blocks or links from it.
- A client renders the text fixed-width, keeping its spacing. It MAY wrap long lines.
- Colour and style are decoration only (§8). A client MAY drop them. A client MAY make a link only from a record in `links`, or from a destination it reads under the rules of the OSC 8 standard; it MUST NOT read a telnet game's destination as a MUDdown game link scheme (§4). A client that receives `links` over a network MUST check them as it would check a URI.
- Terminal text goes in the client's output log region (`role="log"` with `aria-live="polite"`). A client shows its own notices, such as the state of the connection, so that game text cannot imitate them.
- A prompt always travels as an envelope of its own, holding exactly one line. When a prompt turns out to be the start of a longer line, or its line is later completed, the line arrives in an envelope whose `replaces` names the prompt, and the client shows it in the prompt's place. If the client no longer keeps the prompt, it shows the envelope as new.
- `replaces` is not an update (§6.2.2): it puts a new line in place of a prompt, and is used for prompts only.
- Terminal envelopes and the parts of a Markdown message are shown in the order they arrive. A prompt between two parts of a message is a terminal envelope of its own.

### 6.6 Text the Server Did Not Write

A server often puts text it did not write into `muddown`: what a player typed, or text a language model wrote. Every client reads that text as Markdown Text, and a link written by one player and activated by another sends a command.

- Before sending such text, a server MUST escape `[` and `<` in it with a backslash, or take the links out.
- Escaping `[` and `<` does not stop a bare web address such as `https://example.com` from becoming a link. A server MUST also keep every bare web address in such text from becoming a link, for example by putting a zero-width space before the `:` that follows `http`, `https` or `mailto`.
- In the same text, a server MUST escape a line that would open a code block, open or close a collapsible section, or open or close a container block (`:::`), so that the text cannot turn what follows into code, fold it away, or end the block it sits in.
- Whether such text may use emphasis, headings and lists is for the game to decide. A server that does not want it escapes Markdown's punctuation in the text.

## 7. AI Integration Hooks

### 7.1 Tool-Calling Schema

Every interactive link in a MUDdown document maps to a callable tool:

```json
{
  "name": "game_command",
  "description": "Execute a game command",
  "parameters": {
    "type": "object",
    "properties": {
      "command": { "type": "string", "description": "The command to execute" }
    },
    "required": ["command"]
  }
}
```

### 7.2 MCP Resource Exposure

Game state is exposed as MCP resources:

- `muddown://room/current` — Current room as MUDdown
- `muddown://player/inventory` — Player inventory
- `muddown://player/stats` — Player statistics
- `muddown://world/map` — Known map graph
- `muddown://help/{topic}` — Help documentation

### 7.3 Context Window Format

For AI agents, the current game state can be serialized as a single MUDdown document:

```markdown
---
muddown: 0.3.0
context: player-state
player: Tharion
---

:::room{id="iron-gate"}
# The Iron Gate
...
:::

:::player{id="tharion" hp=45 max-hp=50 class="fighter" level=5}
## Inventory
- Longsword (equipped)
- 12 gold coins
- Rusty Key

## Active Effects
- **Torch light** (3 hours remaining)
:::
```

## 8. Accessibility

- Container block types map to ARIA landmarks/roles
- Room blocks → `role="main"`
- Dialogue blocks → `role="group"` with `aria-label="NPC dialogue"`
- Combat blocks → `role="log"` with `aria-live="polite"`
- System blocks → `role="alert"`
- Interactive links include descriptive text suitable for screenreaders
- Clients MUST NOT rely solely on color or visual formatting to convey game information

### 8.1 Messages

- `narrative` and `terminal` messages are shown in the client's output log region (`role="log"` with `aria-live="polite"`), as §6.5 says for terminal text. This includes the Markdown messages a client makes from a telnet game's text (§6.2.1).
- Every mark has a spoken name. A client that draws a mark (§6.2.1) MUST give it an accessible name, such as "Status: busy". A mark sent as a colour gets a name the client chooses. When an update (§6.2.2) changes the mark, the name changes with it.
- A server MUST NOT rely on a mark alone to say something. What the mark says is also in the message's text, so a client that does not draw marks loses nothing.
- When a line takes a prompt's place (§6.5), a client SHOULD NOT make a screen reader announce the prompt's text a second time.

### 8.2 Markdown Text

A client knows what each line of Markdown Text is, and SHOULD pass that on to assistive technology where the platform allows:

- A heading is a heading at the level sent, so that a screen reader can say "heading level 2" and move between headings.
- A list is a list, nested as sent. A numbered item keeps the number it was sent with.
- A table's header row is made of header cells for its columns, so that each cell can be read with its column's header. With `rowHeaders` (§6.2.1), the first cell of each row is the header of its row. The delimiter row, and the lines and shading a client draws, are not read. A header row with no text is not read either, and the table then has no column headers.
- A collapsible section's summary is a button that says its state, collapsed or expanded, and can be reached and toggled from the keyboard. Links inside a folded section cannot be reached until it is unfolded.
- A task's state is said in words with its text, such as "not checked, Feed the cat". A client MUST NOT leave it to the shape of the box alone. When an update (§6.2.2) changes a task, a client SHOULD announce the task and its new state.
- A screen reader hears the text, never Markdown's markers.

## 9. Extensibility

Custom container blocks are permitted using the `x-` prefix:

```markdown
:::x-crafting{station="forge" skill="blacksmithing"}
...
:::
```

Unknown block types MUST be rendered as blockquote-styled containers by conforming clients, preserving their inner Markdown content.

## 10. Conformance Levels

| Level | Requirements |
|-------|-------------|
| **MUDdown Text** | Renders all content as Markdown Text (§1.1). Ignores container attributes and link schemes. |
| **MUDdown Interactive** | Parses container blocks and interactive links, in both link forms (§4). Executes `cmd:` and `go:` links as game commands. |
| **MUDdown Full** | Supports wire protocol, AI hooks, accessibility roles (§8), and federation. |

- Reading the Markdown Text dialect is part of every level, from MUDdown Text up.
- Marks, table hints and updates (§6.2.1, §6.2.2) are optional at every level. A client that supports one follows its rules there and in §8.
- §8.1 and §8.2 bind a client at every level for what it draws: a client that draws marks, tasks, tables or sections meets their requirements, such as a mark's accessible name and a task's state in words, whatever its level. The container roles of §8 belong to MUDdown Full.
- Terminal text (§6.5) belongs to the wire protocol, and so to MUDdown Full. A client that does not read `meta.terminal` shows the envelope's `muddown`, a fenced code block, which is valid at every level.

---

*This specification is a living document. Contributions welcome via pull request.*
