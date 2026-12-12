# Links in the Web Client — Design

**Project 3 of 6 in Phase 12: links a telnet game sends**

Date: 2026-12-12. Status: draft, waiting for the owner's approval.

## Intent

Project 1 let a player log on to a telnet game from `/connect`. Project 2 drew the game's Markdown. This project is the next rung: when a game sends a link, the player can use it. A click sends a command, fills the input line or opens a web page, and the link can carry a style, a tooltip, a menu, a spoiler, a selected state or timed visibility.

The links are the standard **OSC 8 Hyperlinks: MUD Client Extensions** (the text of November 2026), written by the owner. Mudlet, Fado, LociTerm, MudForge and Smudgy implement it in whole or in part. The Markdown Text standard from project 2 says that a Markdown link's destination is read exactly as an OSC 8 URI, so one piece of code serves both ways of writing a link.

The standard is the authority for the escape sequence, the schemes, the configuration, the variables and the security rules. This document says how MUDdown adopts it, and does not restate it. Read the two together.

## Goals

- A game that sends links to a client reporting the variables gets them working on `/connect`, whether written as OSC 8 sequences or as Markdown links: `send:`, `prompt:`, `local:`, web addresses and mail addresses.
- Every member of the configuration works: style, states, tooltip, menu and title, visibility, spoiler, disabled and selection. Short names and presets work.
- A player who uses only a keyboard, or a screen reader, can find and use every link, as the standard's Accessibility section asks.
- The player can turn links off, and the game is told at once with `INFO`.
- Checking a link and deciding what it does live in packages with no DOM, so the desktop, mobile and terminal apps reuse them in project 6.
- The MUDdown specification describes link records in terminal text and in a telnet game's Markdown messages.
- The standard's text is pinned in the repository, as Markdown Text's is.

## Non-goals

- **`gmcp:` links.** GMCP is project 4. Until then the client reports `OSC_HYPERLINKS_GMCP` as `"0"`, a `gmcp:` link shows as plain text, and a `gmcp:` menu item is grayed out.
- **`telnet:` and `telnets:` links.** A browser cannot open a telnet connection. It reaches a game only through that game's `wss://` relay, and a telnet address does not say where the relay is. These links show as plain text, under the standard's rule for an address the client could not connect to.
- **`ftp:` links.** Browsers no longer open them. They show as plain text.
- **The other clients.** The desktop, mobile and terminal apps get links in project 6.
- **MUDdown's own links.** `/play`, the game link schemes (`cmd:`, `go:` and the rest), the MUDdown server and the telnet bridge do not change.
- **Remembering that links are off.** The page stores nothing, so the switch lasts for one visit.
- **Colour in tooltips** (Smudgy's `OSC_HYPERLINKS_TOOLTIP_SGR`) and the IAccessible2 attributes. A browser exposes link semantics through ARIA instead.

## Anti-goals

These would make the project a failure even if it passed its tests:

- A link that does more than its scheme allows: running script, navigating the page itself, or handing the browser any address that is not `http:`, `https:` or `mailto:`.
- A link that lies. Whenever the client itself says what a link does, what it says is true. The standard lets a game's own tooltip take the place of that text, and this design follows it.
- Game text becoming markup. A tooltip, a menu label and a title are plain text.
- A link that acts without the player's own click or key press.
- Links a keyboard player cannot reach or cannot leave.
- Text being lost. A link the client cannot use still shows its text. The only text ever hidden is what the standard's visibility and spoiler members hide.
- Reporting a variable for something the page cannot do.

## Constraints

- **The standard is a draft.** Each variable name lives in one constant.
- **Untrusted input.** Everything in the `telnet-client` skill still applies. A link often comes from another player whose text the game relays.
- **No DOM in `packages/telnet` or `packages/client`.** Mobile, the terminal app and the bridges import them.
- **No new runtime dependency.**
- **The page stores nothing.**
- **Accessibility (spec §8).** Colour never carries meaning alone, and the output stays one `role="log"` region.
- **The standard has no test vectors.** Markdown Text had 237. Here the tests are written from the standard's prose, so a misreading is the main risk. The tests for checking a link are kept as a table of URIs and expected results in one data file, so that the owner can check them against the standard in one place.
- **Limits.** The client accepts a URI of at least 4096 characters (the stream already accepts an OSC sequence of 65,536). Each limit this project adds has a test: 256 presets, 64 menu items, and 16 levels of nesting in a configuration. Past a limit the extra is ignored and the link still works.

## Approaches considered

### Where link code lives

**A. A shared engine, and a page that only draws.** `packages/telnet` checks each link when it arrives. `packages/client` holds the behaviour: the order of an activation, selection groups, visibility timers, visited state, and which style applies in which state. `/connect` adds what needs a browser. **Chosen.** Project 6 reuses everything but the drawing, and links are checked where the standard asks, at arrival.

**B. Everything in the page.** The packages keep recording the raw address, and `/connect` parses and acts on it. Rejected: project 6 would write it three more times, and the security checks would sit in page script.

**C. Translate to MUDdown's own links.** Turn `send:` into `cmd:` and reuse the `/play` code. Rejected: it drops the configuration, and it mixes a third-party game's links with the links MUDdown's own server writes and trusts.

### When a link is checked

**At arrival.** The stream turns a URI into a link record, or into nothing, as soon as its sequence is read. **Chosen.** The standard requires it for `gmcp:`, a preset applies as it was defined when the link was printed, and no later stage ever handles a raw URI.

**At the click.** Rejected: a preset defined later would change a link already on screen, and every client's page code would need the parser.

### How a link travels in a message

**A key and a table.** A run of text carries the key of its link, and the message carries a table from keys to link records. **Chosen.** Two links printed one after the other with the same URI are two links, each with its own selected and visited state, and an address string cannot tell them apart.

**The address, as project 2 recorded it.** Rejected for that reason, and because each client would check the address again.

### Tab on a web page

The standard asks that Tab and Shift+Tab move between links and wrap at the ends of the window. A web page has other controls, and the output can hold hundreds of links ahead of the input line.

**A. The output is one Tab stop, and links cycle inside it.** Tab from the page's controls reaches the output once. With focus in the output, Tab and Shift+Tab move between its links and wrap, with the wrap announced. Escape returns to the input line, and so does typing a character. **Chosen.** It follows the standard, and it keeps the input line one key away. The page says how to leave, so it is not a keyboard trap. The cost: from the input line, the buttons above the output are reached by tabbing forward round the page, not backward through the output.

**B. Every link is an ordinary Tab stop.** Rejected: a player would Tab through the whole scrollback to reach the input line.

## Design

Five layers, each a pull request in a stack.

### Layer 1 — The standard and link records (`packages/spec`, `packages/shared`, `packages/telnet`)

The standard's text is committed as `packages/spec/standards/osc8-hyperlinks/`, with a short README like Markdown Text's. It is a copy and is not edited there.

`packages/shared` gains the types for a link record. A record holds what a click does and the link's configuration, already checked:

- **The action** is one of: send a command; put text in the input line; nothing (`local:`); open a web address; open a mail address.
- **The configuration** holds only members the standard defines, each with the right type, under its full name. A menu is a list of items, each a label with an action, a label with no action (grayed out), or a separator.

`packages/telnet` gains pure functions that turn a URI into a record. They follow the standard's rules and add one, the last in this list:

- The scheme is matched by name, in lower case. A scheme the client does not support gives no record.
- The command or text is everything up to the first unencoded `?`, percent-decoded once. `+` is not a space.
- Parameters are split on `&`. `config` and `preset` are recognised by their literal names before any decoding.
- A web address must be an absolute `http:` or `https:` address with a host. The `config` and `preset` parameters are removed from it and the rest is kept exactly as sent.
- A mail address is rebuilt from its recipients, `subject` and `body` alone, and refused when a recipient holds `?`, `&` or `#` once decoded.
- A configuration that is not a JSON object is ignored and the link still works. Booleans are read in all three forms. A colour is read into numbers, or a known name, and one the client cannot read is ignored.
- Short names are expanded in every object and never inside an array.
- A preset is merged under the link's own configuration, object by object.
- The functions take the list of features the client reports. A member whose variable the client does not report is ignored.
- **The added rule.** The standard says a command is sent as one line. A `send:` or `prompt:` link whose decoded text holds a control character (a line end, `ESC`, any other C0 or C1 control, or `DEL`) gives no record, so it shows as plain text. A menu item with such a command is grayed out.

Two more pure functions say what a link is, for the player to read: the default tooltip (*Send: look*, *Prompt: cast fireball*, *Open browser to: …*, *Write an email to: …*), and the honest form of a piece of text, with invisible and direction-reordering characters shown as visible escapes. Text the game wrote to be read keeps the zero-width joiner, the zero-width non-joiner and the tag characters, as the standard says.

The default tooltip describes what a click does. On a link with a menu that is the first item's action, followed by *Right-click for menu*. A tooltip the game wrote takes the default's place, as the standard says, and the default is then not shown.

Nothing changes for a player in this layer.

### Layer 2 — The stream (`packages/telnet`)

**Links.** The escape parser gives each sequence that opens a link a new key, and its runs carry the key in place of today's address. When the URI gives a record, the record goes out beside the text. A link can run over several lines and several messages and keeps one key.

- A link whose URI gives no record still has a key, so that the Markdown rule from project 2 (a Markdown link under an OSC 8 link shows as typed) keeps working, but it has no record and is drawn as plain text.
- A `preset:` sequence defines a preset and creates no link. Presets are cleared when the connection closes.
- A sequence that ends a link is always acted on.

**The variables.** The negotiator learns all fifteen `OSC_HYPERLINKS` names. It takes the list of features the client supports and reports `"1"` for those and `"0"` for the rest. It remembers which of the names the game has asked about, by name or by asking for every user variable.

**Turning links off and on.** The client has one switch. Turning it sends `INFO` for every `OSC_HYPERLINKS` name the game asked about, in one subnegotiation, with `"0"` for all of them while links are off. While they are off, a sequence that opens a link is ignored. A `preset:` sequence is still stored, so that links work if the player turns them back on.

The capability stays off by default. Nothing reports it until layer 4.

### Layer 3 — Messages and the engine (`packages/shared`, `packages/client`, `packages/spec`)

**Messages.** A `terminal` envelope gains a table of link records beside its lines, and a run's `link` is a key into it. A telnet game's Markdown message gains the same table for the OSC 8 links in its `styles`. `TelnetSession` takes the list of features, gains the switch, and reports the three events that visibility needs: the player sent a line, the game ended a prompt, and text arrived after a quiet gap.

**Markdown links.** The Markdown drawer gains a third link policy for a telnet game, beside `"muddown"` and `"none"`. Under it a destination goes through the same functions as an OSC 8 URI:

- A destination that gives a record is a link. One that gives none, including every MUDdown game scheme such as `cmd:`, shows its text and nothing more.
- A title is the link's tooltip. A tooltip in the configuration takes its place.
- A Markdown link is checked against the presets as they stood when its line arrived.
- A Markdown link with no style of its own is drawn the way the page draws links. An OSC 8 link with no style looks like the text around it, as the standard says.
- A task's box activates the first link in the task's text.

**The engine.** One object for each session, with no DOM and a clock that tests can drive. The page tells it what the player did, and it answers with what to do:

- *Activate a link.* It follows the standard's six steps in order (spoiler, disabled, selection, visibility, action, visited) and returns effects: send this line, put this text in the input line, open this address, open the menu, redraw these links, hide these links.
- *Open a menu, choose an item.* A chosen item runs its own action and never the link's selection callback.
- *Events and timers.* The three events and its own timers hide and show links. The first prompt after a link is printed does not count.
- *Selection.* Groups are kept for the one window. The callback is built from the command as the standard describes.
- *The look of a link.* Given a link and its states (hovered, pressed, focused, focus shown), it returns the style to draw: the base style, then `any-link`, then the one state with the highest priority.
- *What a link says.* The tooltip, the role and the state words a screen reader hears, in the order the standard gives.
- *Links that leave.* The page tells the engine when a link scrolls away, and the engine forgets it.

**Drawing.** The text-run renderer and the Markdown drawer wrap the runs of one link on one line in one element, with its key, its role and its base style. They draw no `href`. A link with no record is not wrapped.

**The specification.** Sections 6.2.1 and 6.5 describe the table and the key. The rule that a client must not make a link from a style's `link` is replaced: a client may make a link only from a record, only under the OSC 8 standard's rules, and never reads a telnet game's destination as a MUDdown game link. The version becomes `0.3.0-draft`.

### Layer 4 — The page (`apps/website`)

`/connect` reports every variable except `OSC_HYPERLINKS_GMCP`, and draws and wires links:

- **Clicks and keys.** One listener on the output handles every link. A click, Enter or Space activates. A right click, the Menu key or Shift+F10 opens the menu. On a touch screen a long press opens it. Outside a link, the browser's own menu is untouched.
- **Effects.** A sent command goes to the game as one line and is echoed like a typed one, and is not added to the input history. A `prompt:` link replaces the input line's text and moves focus there. A web address opens in a new tab with no opener and no referrer, so the game's address is not passed on. A mail address is handed to the browser.
- **The tooltip.** One element, shown when the pointer rests on a link or the link takes keyboard focus. It holds plain text. Escape dismisses it, and the pointer can move onto it.
- **The menu.** One element with menu roles, a title that cannot be chosen, separators and grayed-out items. Arrow keys move, Enter chooses, Escape closes and returns focus to the link.
- **States.** The page tells the engine about hover, press and focus and applies the style it returns. A link with no focus style gets the page's own focus ring.
- **Spoilers.** The text cannot be read by sight or by a screen reader until revealed.
- **Hiding.** A hidden link keeps its space and leaves the Tab order. With `wholeline`, the line's element is removed: a line of terminal text, or in a Markdown message the smallest block that holds the link (a paragraph, a list item, a table row, a heading). When links hide, the page announces how many, once for a burst. When a link that arrived hidden is shown, its text is announced.
- **Roles.** A link is announced as a link, a button, a radio button, a checkbox or a note, by the standard's table, with its state.
- **Tab.** As chosen above. The stops inside the output are its links and the summaries of its folding sections, in the order they appear. A link inside a folded section is skipped. Entering the output, from either side, lands on the newest stop, or on the output itself when it has none. Escape goes to the input line, and so does typing a character, which is new on this page.
- **The switch.** A *Links* button beside *Disconnect*, on at the start of every visit. Turning it off tells the game. The links already on screen keep their look, and their timers and events go on hiding and showing them, but they do nothing when used: no action, no menu, no change of selection, no tooltip, and no place in the Tab order. Turning links on makes them work again.
- **After the connection closes,** the links from that session are in the same state for good. Their timers stop, and a link still waiting to be shown is shown at once, so no text stays hidden.
- **A spoiler can always be revealed,** with links off and after the connection closes, since revealing does nothing outside the page. It stays a button in the Tab order until it is revealed.

Layer 4 also adds one entry to the features page.

### Layer 5 — Documents and the stub game

- The `telnet-client` skill gains the link flow, the engine's rules and the security rules.
- `AGENTS.md` and the project plan are updated where they describe what changed.
- The stub game gains a demonstration script that sends one of every kind of link, for checking the page by hand.
- The wiki's developer and client pages are updated after the stack merges.

## Security

Each client rule in the standard's Security section, and where it is met:

- **Schemes by name.** Layer 1 makes a record only for `send:`, `prompt:`, `local:`, `http:`, `https:` and `mailto:`. Nothing else reaches the page as a link.
- **Never build source from a link.** A record is data. The page never builds HTML, a script or an `href` from one. Commands go to the session as strings, and addresses go to the browser's own open call.
- **Never fall back.** A `local:` link sends nothing, whatever its configuration. A `gmcp:` link is plain text and is never typed at the game.
- **Show the target honestly.** Every default tooltip and menu hint uses the honest form of the text.
- **Server text is plain text.** Tooltips, labels and titles are set as text, never as markup.
- **Caps.** The stream's existing cap on a sequence stands, and a sequence with no terminator ends at the end of its line.
- **An open link can end** while links are off.
- **Capability changes are reported** with `INFO` at once.
- **The callback stays on the action that runs.** A link with a menu sends no selection callback.
- **Only the player activates.** The engine acts only on calls the page makes from a click or a key press on that link.

Rules of MUDdown's own that still stand: a telnet game's text never becomes a MUDdown game link, and nothing from a game is fetched.

## Testing

- **The link table** (`packages/telnet`): a data file of URIs with the record each must give, covering every example in the standard and every rule in its lists. It also covers hostile input: `javascript:`, `data:` and `file:` addresses, a scheme in upper case, markup in every string, a `mailto:` with `attach`, an encoded `config` name, and a configuration nested past the limit.
- **Stream:** links across lines and messages, a link left open, two links with one URI, presets defined and redefined, every split point of a sample stream, the fifteen variables in `IS`, `INFO` after the switch, and a link that ends while links are off.
- **Engine:** the six steps in order, for every pairing of spoiler, disabled, selection, visibility and menu; each selection callback in the standard's examples; each visibility action with each event, driven by a test clock; the priority of states.
- **Drawing:** every text position with `<script>`, an `<img onerror>` and a quote character; no `href` in any output; the three link policies.
- **End to end:** the stub game sends links. The protocol suite checks the variables and the records a session emits.
- **Browser, `/connect`:** a click that sends, a link that fills the input line, a web link that opens a new tab, a tooltip by pointer and by keyboard, a menu by right click and by keyboard, a spoiler, a radio group whose callback reaches the stub, a hint that hides at the next prompt, the switch and the `INFO` it sends, Tab through the output and Escape back, a hostile link, and the roles and names a screen reader gets.
- **Project 2's vectors** still pass.

## Rollout

- A stack of pull requests, one per layer, in the order above.
- `/connect` reports the variables only in layer 4. Before that the option is off and games send no links.
- Nothing changes on MUDdown's own wire or in `/play`, so no release of another client has to come first.
- Nothing here depends on the going-live steps left from project 1.

## Calls made in this design, for the owner to check

1. **`telnet:` and `telnets:` links are plain text on the web**, although the client reports `OSC_HYPERLINKS`, the variable that covers them.
2. **`ftp:` links are plain text.**
3. **`gmcp:` waits for project 4** and reports `"0"`.
4. **Tab cycles inside the output and Escape leaves it**, instead of every link being a Tab stop on the page. Section summaries are stops in the same cycle.
5. **A long press opens the menu on a touch screen.** The standard names only the secondary button and two keys.
6. **A link sends no `href` to the page.** The page opens web and mail addresses itself, so a spoiler or a disabled link cannot be bypassed with a middle click.
7. **A web address opens in a new tab with no referrer.**
8. **A command a link sends is echoed and is not added to the input history.**
9. **Presets are still stored while links are off.**
10. **Turning links off also stops the links already on screen**, and turning them on revives them. They keep their look and their timers meanwhile.
11. **Links stop working when the connection closes**, and a link still waiting to be shown is shown.
12. **A hidden link keeps its space in Markdown text too.** The standard lets a client close the gap.
13. **`wholeline` in a Markdown message removes the smallest block holding the link.**
14. **A link that arrives hidden is announced when it shows.**
15. **The link table is a data file of our own**, not vectors from the standard. It could be offered to the standard later.
16. **The specification's version becomes `0.3.0-draft`.**
17. **One features-page entry** in layer 4.
18. **Limits:** 256 presets, 64 menu items, 16 levels of nesting.
19. **A game's own tooltip replaces the text that says what a link does**, as the standard says, even though the link may come from another player. The page could show both. It does not.
20. **A command that holds a control character is refused.** The standard says one line and does not say what a client does with `send:a%0Ab`.
21. **A spoiler can be revealed with links off and after the connection closes.**
22. **No check against a real game is planned.** The owner knows which links StickMUD sends, so a session against its test server through the stand-in relay is the owner's to run or to ask for.

## Questions this raised for the standard

- Should a browser client, which cannot open `telnet:` or `ftp:` addresses, report `OSC_HYPERLINKS`? Today one variable covers web, mail and telnet links.
- Does a client store a `preset:` definition while links are off?
- How does Tab wrapping apply where the window is one region of a page with other controls?
- How does a player on a touch screen open a menu or see a tooltip?
- What happens to a link on screen after the connection closes?
- Do the links already on screen stop working when the player turns links off?
- What does a client do with a command that holds a line end or another control character once decoded?
- Should a client show a link's real action beside a tooltip the game wrote, since the link may come from another player?

## What is left to the builder

- The TypeScript names and signatures, and the shape of a link record beyond what Layer 1 says.
- How a Markdown link's line learns which presets stood when it arrived. The minimum: a test where a preset is redefined between two links in one network chunk, and each link gets the definition that came before it.
- How states are drawn (inline style, classes or custom properties), as long as the engine decides which style applies.
- The exact list of characters the honest form escapes. The minimum: the C0 and C1 controls, the bidirectional controls, the zero-width characters, the soft hyphen, the byte-order mark and the tag characters.
- The set of colour names. The minimum: the CSS named colours.
- The look of the tooltip, the menu, the spoiler and the focus ring, within the page's existing style.
- How long a long press is, and how long the pointer rests before a tooltip shows.
- Class names and where the page's link code lives.
