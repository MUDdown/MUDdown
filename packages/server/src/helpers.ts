import { randomUUID } from "node:crypto";
import type { ItemDefinition, NpcDefinition, ServerMessage } from "@muddown/shared";
import type { HintContext } from "./llm.js";

// ─── Direction Aliases ───────────────────────────────────────────────────────

export const dirAliases: Record<string, string> = {
  n: "north", s: "south", e: "east", w: "west", u: "up", d: "down",
  ne: "northeast", nw: "northwest", se: "southeast", sw: "southwest",
};

// ─── Session Displacement ────────────────────────────────────────────────────

/**
 * Find existing sessions that should be displaced because a new connection
 * is logging in with the same `characterId`. Returns the matching entries
 * (excluding `newWs` itself) so the caller can save state, notify the old
 * client, and close the WebSocket. Guests (`characterId === null`) never
 * displace anyone — multiple anonymous players are allowed.
 */
export function findDisplacedSessions<W, S extends { characterId: string | null }>(
  sessions: Map<W, S>,
  newWs: W,
  newCharacterId: string | null,
): Array<{ ws: W; session: S }> {
  if (!newCharacterId) return [];
  const out: Array<{ ws: W; session: S }> = [];
  for (const [existingWs, existing] of sessions) {
    if (existing.characterId === newCharacterId && existingWs !== newWs) {
      out.push({ ws: existingWs, session: existing });
    }
  }
  return out;
}

/**
 * Run the displacement effect for one stale session: save state, remove
 * from the registry, send the player-facing notice, then close the
 * WebSocket with `WS_CLOSE_DISPLACED`. Side effects are injected so the
 * caller can swap in real DB / WebSocket implementations and tests can
 * assert ordering with no transport.
 *
 * Ordering invariant: `delete` happens *before* `close` so the old
 * connection's `ws.on("close")` handler (which fires when `close()` is
 * processed) sees an empty lookup and skips its own redundant save.
 */
export function displaceSession<W, S extends { characterId: string | null }>(
  match: { ws: W; session: S },
  effects: {
    save: (s: S) => boolean;
    deleteFromRegistry: (ws: W) => void;
    notify: (ws: W) => void;
    close: (ws: W) => void;
    onSaveFailed?: (s: S) => void;
  },
): void {
  const { ws, session } = match;
  // All four effects are best-effort: a misbehaving DB, socket, or
  // registry entry must not stall eviction, since the new connection has
  // already claimed the character.
  let saveOk = false;
  try {
    saveOk = effects.save(session);
  } catch (err) {
    console.warn("Error saving displaced session state:", err);
  }
  if (!saveOk) {
    effects.onSaveFailed?.(session);
  }
  try {
    effects.deleteFromRegistry(ws);
  } catch (err) {
    console.warn("Error removing displaced session from registry:", err);
  }
  try {
    effects.notify(ws);
  } catch (err) {
    console.warn("Error notifying displaced WebSocket:", err);
  }
  try {
    effects.close(ws);
  } catch (err) {
    console.warn("Error closing displaced WebSocket:", err);
  }
}

// ─── Item Lookup ─────────────────────────────────────────────────────────────

export function findItemByName(
  query: string,
  itemIds: string[],
  itemDefs: Map<string, ItemDefinition>,
): ItemDefinition | undefined {
  const q = query.toLowerCase();
  for (const id of itemIds) {
    const def = itemDefs.get(id);
    if (!def) continue;
    if (def.id.toLowerCase() === q || def.name.toLowerCase() === q) return def;
  }
  // Partial match fallback
  for (const id of itemIds) {
    const def = itemDefs.get(id);
    if (!def) continue;
    if (def.id.toLowerCase().includes(q) || def.name.toLowerCase().includes(q)) return def;
  }
  return undefined;
}

// ─── /stats Payload ──────────────────────────────────────────────────────────

/**
 * Build the JSON payload returned by `GET /stats`, which the telnet bridge
 * polls to fill in MSSP variables advertised to MUD crawlers. `levels` is
 * 0 until a level system ships (not a fallback "unknown" sentinel — the
 * server authoritatively knows the current value).
 */
export function buildStatsPayload(input: {
  players: number;
  uptime: number;
  rooms: Map<string, { attributes: Record<string, unknown> }>;
  itemDefsSize: number;
  npcDefsSize: number;
  helpfilesCount: number;
  classesCount: number;
}): {
  players: number;
  uptime: number;
  areas: number;
  rooms: number;
  objects: number;
  mobiles: number;
  helpfiles: number;
  classes: number;
  levels: number;
} {
  const regions = new Set<string>();
  for (const room of input.rooms.values()) {
    const region = room.attributes.region;
    if (typeof region === "string" && region.length > 0) regions.add(region);
  }
  return {
    players: input.players,
    uptime: input.uptime,
    areas: regions.size,
    rooms: input.rooms.size,
    objects: input.itemDefsSize,
    mobiles: input.npcDefsSize,
    helpfiles: input.helpfilesCount,
    classes: input.classesCount,
    levels: 0,
  };
}

// ─── NPC Lookup ──────────────────────────────────────────────────────────────

export function findNpcInRoom(
  query: string,
  roomId: string,
  roomNpcs: Map<string, string[]>,
  npcDefs: Map<string, NpcDefinition>,
): NpcDefinition | undefined {
  const npcIds = roomNpcs.get(roomId) ?? [];
  const q = query.toLowerCase();
  // Exact match
  for (const id of npcIds) {
    const npc = npcDefs.get(id);
    if (!npc) continue;
    if (npc.id.toLowerCase() === q || npc.name.toLowerCase() === q) return npc;
  }
  // Partial match fallback
  for (const id of npcIds) {
    const npc = npcDefs.get(id);
    if (!npc) continue;
    if (npc.id.toLowerCase().includes(q) || npc.name.toLowerCase().includes(q)) return npc;
  }
  return undefined;
}

// ─── Combine Deduplication ───────────────────────────────────────────────────

export function findUnclaimedIndex(arr: string[], target: string, claimed: Set<number>): number {
  let searchFrom = 0;
  while (searchFrom < arr.length) {
    const idx = arr.indexOf(target, searchFrom);
    if (idx === -1) break;
    if (!claimed.has(idx)) return idx;
    searchFrom = idx + 1;
  }
  return -1;
}

// ─── HTML Comment Stripping ──────────────────────────────────────────────────

export function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->\r?\n?/g, "");
}

// ─── Dialogue Text Escaping ──────────────────────────────────────────────────

export function escapeDialogueText(text: string): string {
  return text.replace(/"/g, "'");
}

// ─── Player-Talk Echo & NPC Acknowledgement ──────────────────────────────────
//
// When a player speaks to an NPC on the LLM dialogue path, there is a
// perceptible generation delay. We fill that gap with two short messages
// emitted before the LLM call returns:
//
//   1. `buildPlayerTalkEcho` — echoes the player's own message back so they
//      can see what they said while the NPC "thinks". This matches the
//      long-standing MUD convention of echoing spoken commands.
//
//   2. `buildNpcAcknowledgement` — a non-verbal pose ("NPC pauses,
//      considering your words…") that signals the NPC heard the player
//      and is about to respond. Randomized from a small pool so repeated
//      interactions don't feel scripted.
//
// Both helpers return valid MUDdown container blocks. They are pure so the
// call site can decide when to emit them.

/** Non-verbal acknowledgement poses used while an NPC is composing a reply. */
export const NPC_ACKNOWLEDGEMENT_POSES: readonly string[] = [
  "pauses, considering your words",
  "nods slowly, weighing what you have said",
  "tilts their head thoughtfully",
  "glances at you, taking a moment to think",
  "strokes their chin, contemplating",
  "meets your gaze and pauses before answering",
] as const;

/** Fallback pose used only if `NPC_ACKNOWLEDGEMENT_POSES` is ever emptied. */
const NPC_ACKNOWLEDGEMENT_FALLBACK = "pauses before answering";

/**
 * Build a `:::dialogue` block echoing the player's spoken message back to
 * them. The echo is **not verbatim** — links, web addresses and line ends
 * are broken (via `sanitizeUntrustedText`), surrounding whitespace is trimmed
 * and embedded double-quotes are converted to single-quotes (via
 * `escapeDialogueText`) so the text cannot break MUDdown attribute
 * parsing. This matches the normalization the NPC's own reply will go
 * through, keeping the two lines visually consistent. Returns an empty
 * string if the message is empty after trimming (callers should not
 * send empty echoes).
 */
export function buildPlayerTalkEcho(
  npcId: string,
  npcName: string,
  message: string,
): string {
  const trimmed = message.trim();
  if (!trimmed) return "";
  const safe = escapeDialogueText(sanitizeUntrustedText(trimmed));
  return `:::dialogue{npc="${npcId}" mood="player-says"}\n> **You** say to **${npcName}**, "${safe}"\n:::`;
}

/**
 * Build a `:::dialogue` block describing a brief non-verbal NPC
 * acknowledgement. Selects a pose from `NPC_ACKNOWLEDGEMENT_POSES` using
 * the supplied `rng` function (defaults to `random`). Passing a
 * seeded rng in tests gives reproducible output; otherwise the pose is
 * random per call.
 *
 * Guaranteed to return a non-empty block: if the pose pool is somehow
 * empty (e.g. a refactor accidentally clears it) a conservative fallback
 * pose is used instead of letting `undefined` reach the wire.
 */
export function buildNpcAcknowledgement(
  npcId: string,
  npcName: string,
  rng: () => number = random,
): string {
  const poses = NPC_ACKNOWLEDGEMENT_POSES;

  // Empty-pool guard: if the pose list is ever cleared by a refactor,
  // use the fallback directly rather than computing an index into a
  // zero-length array.
  if (poses.length === 0) {
    return `:::dialogue{npc="${npcId}" mood="thoughtful"}\n**${npcName}** ${NPC_ACKNOWLEDGEMENT_FALLBACK}.\n:::`;
  }

  // Math.random() returns a value in [0, 1), so Math.floor(rng() * N)
  // normally produces an integer in [0, N-1]. Clamp against a hostile
  // rng that returns NaN, Infinity, a negative, or a value >= 1.
  let idx = Math.floor(rng() * poses.length);
  if (!Number.isFinite(idx) || idx < 0) idx = 0;
  else if (idx >= poses.length) idx = poses.length - 1;
  const pose = poses[idx];
  return `:::dialogue{npc="${npcId}" mood="thoughtful"}\n**${npcName}** ${pose}.\n:::`;
}

/**
 * Compose the filler messages the game server should emit before awaiting
 * the LLM dialogue call, given what the player just said.
 *
 * Returns an array of MUDdown blocks in display order (may be empty):
 *
 *   • `playerMessage === null`     → `[]` (the "start" greeting path has
 *     no player utterance, so there is nothing to echo and no perceived
 *     latency gap worth filling).
 *   • whitespace-only utterance    → `[ack]` (echo is suppressed because
 *     there is nothing meaningful to repeat, but the NPC acknowledgement
 *     still communicates that the command was received).
 *   • normal utterance             → `[echo, ack]`.
 *
 * Kept pure so the integration path in `handleTalk` stays covered by
 * focused unit tests without mocking WebSockets.
 */
export function buildTalkFillerMessages(
  npcId: string,
  npcName: string,
  playerMessage: string | null,
  rng: () => number = random,
): string[] {
  if (playerMessage === null) return [];
  const messages: string[] = [];
  const echo = buildPlayerTalkEcho(npcId, npcName, playerMessage);
  if (echo) messages.push(echo);
  const ack = buildNpcAcknowledgement(npcId, npcName, rng);
  if (ack) messages.push(ack);
  return messages;
}

// ─── Markdown Link Escaping ──────────────────────────────────────────────────

export function escapeMarkdownLinkLabel(text: string): string {
  return text.replace(/\\/g, "\\\\")
    .replace(/\]/g, "\\]")
    .replace(/\[/g, "\\[")
    .replace(/[\r\n]+/g, " ");
}

/** A link destination in the dialect's form: control characters, `<`, `>` and `\` removed; between `<` and `>` when it holds a space or a parenthesis. */
export function linkDest(dest: string): string {
  const clean = dest.replace(/[\u0000-\u001f\u007f<>\\]/g, "");
  return /[ ()]/.test(clean) ? `<${clean}>` : clean;
}

// ─── Dice Rolling ────────────────────────────────────────────────────────────

const unseeded = (): number => Math.random();
let source: () => number = unseeded;

export function parseSeed(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return n <= 0xffffffff ? n : undefined;
}

/** Install a deterministic mulberry32 generator as the random source. */
export function seedRandom(seed: number): void {
  let state = seed >>> 0;
  source = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function resetRandom(): void {
  source = unseeded;
}

/** Current random source; every server random choice goes through this. */
export function random(): number {
  return source();
}

export function rollD20(): number {
  return Math.floor(random() * 20) + 1;
}

/**
 * Parse a dice expression like "1d6", "2d8+3", "1d4-1" and roll it.
 * Returns { rolls, modifier, total }.
 */
export function rollDice(expr: string): { rolls: number[]; modifier: number; total: number } {
  const match = expr.match(/^([1-9]\d*)d([1-9]\d*)([+-]\d+)?$/);
  if (!match) {
    console.error(`rollDice: invalid dice expression "${expr}" — defaulting to 0`);
    return { rolls: [0], modifier: 0, total: 0 };
  }
  const count = parseInt(match[1], 10);
  const sides = parseInt(match[2], 10);
  const modifier = match[3] ? parseInt(match[3], 10) : 0;
  const rolls: number[] = [];
  for (let i = 0; i < count; i++) {
    rolls.push(Math.floor(random() * sides) + 1);
  }
  const total = rolls.reduce((a, b) => a + b, 0) + modifier;
  return { rolls, modifier, total: Math.max(0, total) };
}

// ─── Combat Helpers ──────────────────────────────────────────────────────────

export interface AttackResult {
  roll: number;
  attackBonus: number;
  total: number;
  targetAc: number;
  hit: boolean;
  damage: number;
  damageRolls: number[];
  damageModifier: number;
}

export function resolveAttack(attackBonus: number, damageExpr: string, targetAc: number): AttackResult {
  const roll = rollD20();
  const total = roll + attackBonus;
  const hit = roll === 20 || (roll !== 1 && total >= targetAc);
  let damage = 0;
  let damageRolls: number[] = [];
  let damageModifier = 0;
  if (hit) {
    const d = rollDice(damageExpr);
    damage = Math.max(1, d.total); // minimum 1 damage on hit
    damageRolls = d.rolls;
    damageModifier = d.modifier;
  }
  return { roll, attackBonus, total, targetAc, hit, damage, damageRolls, damageModifier };
}

export function formatAttackLine(
  attackerName: string,
  targetName: string,
  weaponName: string | undefined,
  result: AttackResult,
  targetHp: number,
  targetMaxHp: number,
): string {
  const weapon = weaponName ? ` with a ${weaponName}` : "";
  const lines: string[] = [];
  lines.push(`**${attackerName}** attacks **${targetName}**${weapon}...`);
  if (result.hit) {
    lines.push(`*Roll: ${result.roll} + ${result.attackBonus} = ${result.total} vs AC ${result.targetAc}* — **Hit!**`);
    lines.push(`Damage: ${result.damage} → ${targetName} HP: ${targetHp}/${targetMaxHp}`);
  } else {
    lines.push(`*Roll: ${result.roll} + ${result.attackBonus} = ${result.total} vs AC ${result.targetAc}* — **Miss!**`);
  }
  return lines.join("\n");
}

export function getPlayerAttackBonus(
  baseBonus: number,
  equippedWeaponId: string | null,
  itemDefs: Map<string, ItemDefinition>,
): number {
  if (!equippedWeaponId) return baseBonus;
  const weapon = itemDefs.get(equippedWeaponId);
  if (!weapon?.equippable) return baseBonus;
  return baseBonus + (weapon.attackBonus ?? 0);
}

export function getPlayerDamage(
  baseDamage: string,
  equippedWeaponId: string | null,
  itemDefs: Map<string, ItemDefinition>,
): string {
  if (!equippedWeaponId) return baseDamage;
  const weapon = itemDefs.get(equippedWeaponId);
  if (!weapon?.equippable || !weapon.damage) return baseDamage;
  return weapon.damage;
}

export function getPlayerAc(
  baseAc: number,
  equippedArmorId: string | null,
  equippedAccessoryId: string | null,
  itemDefs: Map<string, ItemDefinition>,
): number {
  let ac = baseAc;
  for (const id of [equippedArmorId, equippedAccessoryId]) {
    if (!id) continue;
    const item = itemDefs.get(id);
    if (item?.equippable && item.acBonus != null) {
      ac += item.acBonus;
    }
  }
  return ac;
}

// ─── Defeat Reset ────────────────────────────────────────────────────────────

export interface DefeatResetTarget {
  combat: unknown;
  hp: number;
  maxHp: number;
  currentRoom: string;
}

export function resetPlayerAfterDefeat(target: DefeatResetTarget, respawnRoom: string): void {
  target.combat = null;
  target.hp = target.maxHp;
  target.currentRoom = respawnRoom;
}

// ─── Inventory State Builder ─────────────────────────────────────────────────

export interface InventoryItemState {
  id: string;
  name: string;
  equippable: boolean;
  usable: boolean;
}

export interface InventoryState {
  items: InventoryItemState[];
  equipped: Record<string, { id: string; name: string } | null>;
}

export function buildInventoryState(
  inventory: string[],
  equipped: Record<string, string | null>,
  itemDefs: Map<string, ItemDefinition>,
): InventoryState {
  const items = inventory.map(id => {
    const def = itemDefs.get(id);
    return {
      id,
      name: def?.name ?? id,
      equippable: def?.equippable ?? false,
      usable: def?.usable ?? false,
    };
  });

  const equippedState: Record<string, { id: string; name: string } | null> = {};
  for (const [slot, id] of Object.entries(equipped)) {
    if (id) {
      const def = itemDefs.get(id);
      equippedState[slot] = { id, name: def?.name ?? id };
    } else {
      equippedState[slot] = null;
    }
  }

  return { items, equipped: equippedState };
}

// ─── Token Bucket Rate Limiter ───────────────────────────────────────────────

/**
 * A token-bucket rate limiter. Each bucket starts full and refills at a
 * constant rate. Callers consume one token per request; when the bucket is
 * empty the request is rejected (returns false).
 *
 * Designed to be stored per-session so each player has independent limits.
 */
export class TokenBucket {
  private tokens: number;
  private lastRefill: number;

  constructor(
    private readonly capacity: number,
    private readonly refillRate: number, // tokens per second
  ) {
    if (!Number.isFinite(capacity) || capacity <= 0) {
      throw new Error(`TokenBucket: capacity must be a positive finite number, got ${capacity}`);
    }
    if (!Number.isFinite(refillRate) || refillRate <= 0) {
      throw new Error(`TokenBucket: refillRate must be a positive finite number, got ${refillRate}`);
    }
    this.tokens = capacity;
    this.lastRefill = Date.now();
  }

  /** Try to consume one token. Returns true if allowed, false if throttled. */
  consume(): boolean {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = Math.max(0, (now - this.lastRefill) / 1000);
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillRate);
    // Always update lastRefill so the bucket refills in continuous wall-clock time,
    // regardless of whether the previous consume() succeeded or was throttled.
    this.lastRefill = now;
  }
}

// ─── Help Entries ────────────────────────────────────────────────────────────

export interface HelpEntry {
  command: string;
  aliases: string[];
  usage: string;
  description: string;
  detail: string;
  examples: string[];
}

export const helpEntries: Record<string, HelpEntry> = {
  look: {
    command: "look",
    aliases: ["l"],
    usage: "look",
    description: "Look around the current room",
    detail: "Displays the full room description including exits, NPCs present, and items on the ground.",
    examples: ["look", "l"],
  },
  go: {
    command: "go",
    aliases: ["north", "south", "east", "west", "up", "down", "n", "s", "e", "w", "u", "d", "ne", "nw", "se", "sw", "northeast", "northwest", "southeast", "southwest"],
    usage: "go <direction>",
    description: "Move in a direction (n, s, e, w, u, d, ne, nw, se, sw)",
    detail: "Moves your character to an adjacent room. You can type the full direction name, an abbreviation, or use `go <direction>`. You cannot move while in combat — use `flee` first.",
    examples: ["go north", "north", "n", "go up", "sw"],
  },
  examine: {
    command: "examine",
    aliases: [],
    usage: "examine <thing>",
    description: "Examine something in the room",
    detail: "Shows a detailed description of an item on the ground or in your inventory. Also works for items you are carrying.",
    examples: ["examine rusty key", "examine bread"],
  },
  talk: {
    command: "talk",
    aliases: [],
    usage: "talk <npc> [message]",
    description: "Talk to an NPC",
    detail: "Starts or continues a conversation with an NPC in the room. You can speak freely — NPCs understand natural language and will respond in character. Say goodbye to end a conversation.",
    examples: ["talk crier", "talk priestess I need healing", "talk gorath Tell me about your forge"],
  },
  get: {
    command: "get",
    aliases: ["take"],
    usage: "get <item>",
    description: "Pick up an item",
    detail: "Picks up an item from the ground in the current room and adds it to your inventory. Some items are fixed in place and cannot be picked up.",
    examples: ["get rusty key", "take bread"],
  },
  drop: {
    command: "drop",
    aliases: [],
    usage: "drop <item>",
    description: "Drop an item from your inventory",
    detail: "Removes an item from your inventory and places it on the ground in the current room. Equipped items must be unequipped first.",
    examples: ["drop bread", "drop rusty key"],
  },
  inventory: {
    command: "inventory",
    aliases: ["inv", "i"],
    usage: "inventory",
    description: "Show your inventory and equipment",
    detail: "Lists all items you are carrying and what you have equipped in each slot (weapon, armor, accessory).",
    examples: ["inventory", "inv", "i"],
  },
  equip: {
    command: "equip",
    aliases: [],
    usage: "equip <item>",
    description: "Equip a weapon, armor, or accessory",
    detail: "Equips an item from your inventory into its appropriate slot. The item must be equippable. If a slot is already occupied, unequip the current item first.",
    examples: ["equip rusty sword", "equip cloak"],
  },
  unequip: {
    command: "unequip",
    aliases: [],
    usage: "unequip <slot>",
    description: "Unequip an item (weapon, armor, accessory)",
    detail: "Removes the item from the specified equipment slot and returns it to your inventory.",
    examples: ["unequip weapon", "unequip armor", "unequip accessory"],
  },
  use: {
    command: "use",
    aliases: [],
    usage: "use <item>",
    description: "Use an item",
    detail: "Activates a usable item from your inventory. Effects depend on the item — food heals you, a lantern lights a dark room, a rod lets you fish, and so on.",
    examples: ["use bread", "use fishing rod", "use candle"],
  },
  combine: {
    command: "combine",
    aliases: [],
    usage: "combine <item> with <item>",
    description: "Combine two items together",
    detail: "Attempts to combine two items from your inventory using a known recipe. Both items are consumed and a new item is produced if the recipe is valid.",
    examples: ["combine broken lantern with candle"],
  },
  attack: {
    command: "attack",
    aliases: [],
    usage: "attack <npc>",
    description: "Attack a hostile NPC",
    detail: "Initiates combat with an NPC in the room. Combat is turn-based — each `attack` command resolves one round. Your equipped weapon affects your damage and attack bonus.",
    examples: ["attack gorath", "attack bandit"],
  },
  flee: {
    command: "flee",
    aliases: [],
    usage: "flee",
    description: "Flee from combat",
    detail: "Attempts to escape from combat. You will move to a random adjacent room. If there are no exits, you cannot flee.",
    examples: ["flee"],
  },
  say: {
    command: "say",
    aliases: [],
    usage: "say <message>",
    description: "Say something to others in the room",
    detail: "Broadcasts a message to all other players in the same room. Only players in your current room will see it.",
    examples: ["say Hello everyone!", "say Anyone know where the key is?"],
  },
  who: {
    command: "who",
    aliases: [],
    usage: "who",
    description: "See who is online",
    detail: "Shows a list of all players currently connected to the game and which room they are in.",
    examples: ["who"],
  },
  help: {
    command: "help",
    aliases: [],
    usage: "help [command]",
    description: "Show help or detailed command info",
    detail: "Without an argument, shows the full command list. With a command name, shows detailed usage, examples, and tips for that specific command.",
    examples: ["help", "help go", "help talk", "help combine"],
  },
  hint: {
    command: "hint",
    aliases: [],
    usage: "hint",
    description: "Get a context-aware hint",
    detail: "Provides a helpful suggestion based on your current situation — where you are, what you're carrying, and what's around you. Uses AI when available, otherwise shows general tips.",
    examples: ["hint"],
  },
  lore: {
    command: "lore",
    aliases: ["ask"],
    usage: "lore <question>",
    description: "Ask about game world lore",
    detail: "Ask any question about the game world — places, NPCs, items, history, or game commands. The lorekeeper searches the world knowledge base and answers using AI when available, or shows relevant excerpts directly.",
    examples: ["lore who is the priestess?", "lore what are the Eltharan ruins?", "lore where can I find a weapon?", "ask tell me about the smugglers"],
  },
  quit: {
    command: "quit",
    aliases: ["exit"],
    usage: "quit",
    description: "Save and disconnect",
    detail: "Saves your character's progress (location, inventory, equipment, HP) and disconnects you from the server. You can reconnect later and resume where you left off.",
    examples: ["quit", "exit"],
  },
};

/** Look up a help entry by command name or alias. */
export function getHelpEntry(query: string): HelpEntry | undefined {
  const q = query.toLowerCase();
  if (Object.hasOwn(helpEntries, q)) return helpEntries[q];
  for (const entry of Object.values(helpEntries)) {
    if (entry.aliases.includes(q)) return entry;
  }
  return undefined;
}

/** Check whether a command string starts with a recognized game verb. */
export function isValidCommand(command: string): boolean {
  const verb = command.trim().split(/\s+/)[0]?.toLowerCase();
  if (!verb) return false;
  return getHelpEntry(verb) !== undefined;
}

/** Build the MUDdown content string for a single command's detail block. */
export function buildHelpBlock(entry: HelpEntry): string {
  const aliasLine = entry.aliases.length > 0
    ? `\n**Aliases:** ${entry.aliases.map(a => `\`${a}\``).join(", ")}`
    : "";
  const examplesBlock = entry.examples.map(e => `- \`${e}\``).join("\n");
  return `:::system{type="help"}
# Help: ${entry.command}

**Usage:** \`${entry.usage}\`${aliasLine}

${entry.detail}

## Examples

${examplesBlock}
:::`;
}

/** Build the MUDdown content string for the full command table. */
export function buildHelpTable(entries: Record<string, HelpEntry>): string {
  const rows = Object.values(entries).map(e =>
    `| [${e.command}](help:${e.command}) | ${e.description} |`
  ).join("\n");
  return `:::system{type="help"}
# Commands

| Command | Description |
|---------|-------------|
${rows}

You can also click on **links** in room descriptions to interact.
Type \`help <command>\` for detailed usage and examples.
:::`;
}

/** Neutralize content that could break out of a MUDdown container block. */
function sanitizeBlockContent(value: string): string {
  return value
    .split("\n")
    .map(line => /^:{3,}/.test(line) ? line.replace(/^:{3,}/, m => "\u200b" + m) : line)
    .join("\n");
}

/** Build the MUDdown content string for a hint block. */
export function buildHintBlock(hint: string, suggestedCommands: string[]): string {
  const safeHint = sanitizeBlockContent(hint);
  const cmdSection = suggestedCommands.length > 0
    ? `\n\n**Try:**\n${suggestedCommands.map(c => `- \`${sanitizeBlockContent(c)}\``).join("\n")}`
    : "";
  return `:::system{type="hint"}\n${safeHint}${cmdSection}\n:::`;
}

/** Build the MUDdown content string for a lore answer block. */
export function buildLoreBlock(answer: string, sources: string[]): string {
  const safeAnswer = sanitizeBlockContent(answer);
  const sourceSection = sources.length > 0
    ? `\n\n*Sources: ${sources.map(s => sanitizeBlockContent(s)).join(", ")}*`
    : "";
  return `:::system{type="lore"}\n${safeAnswer}${sourceSection}\n:::`;
}

/**
 * Build the MUDdown content string for a world-scope system broadcast block.
 *
 * Marks the envelope as `scope="world"` per SPECIFICATION.md §3.6 so external
 * transports (Discord feed channel, IRC bridge) can route it to a shared
 * channel. Use only for content safe to share publicly: server lifecycle,
 * scheduled downtime, public events.
 *
 * `systemType` is narrowed at compile time to the {@link WorldBroadcastType}
 * allowlist and is also validated at runtime: any value outside the allowlist
 * (e.g. an untyped JS caller passing arbitrary text, or future enum drift)
 * falls back to `"notification"` so a hostile or malformed value can't smuggle
 * extra attributes into the opening fence.
 */
export type WorldBroadcastType = "notification" | "shutdown" | "boot" | "event";

const WORLD_BROADCAST_TYPES: ReadonlySet<WorldBroadcastType> = new Set([
  "notification",
  "shutdown",
  "boot",
  "event",
]);

export function buildWorldBroadcastBlock(
  text: string,
  systemType: WorldBroadcastType = "notification",
): string {
  const safeType = WORLD_BROADCAST_TYPES.has(systemType) ? systemType : "notification";
  const safeText = sanitizeBlockContent(text);
  return `:::system{type="${safeType}" scope="world"}\n${safeText}\n:::`;
}

// ─── Public /feed Endpoint Helpers ───────────────────────────────────────────

/**
 * Resolve the client IP for an incoming HTTP/WS request.
 *
 * When `trustProxy` is true, reads the rightmost (closest-hop) entry from
 * `X-Forwarded-For` so the immediate proxy's appended client IP is used and
 * any client-supplied prefix is ignored. When false (the safe default for
 * deployments that don't sit behind a reverse proxy), falls back to the
 * socket peer address — clients cannot forge that.
 *
 * Returns `"unknown"` when no address can be resolved so per-IP bookkeeping
 * still has a stable key (one shared bucket for unidentifiable peers).
 */
export function getClientIp(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  remoteAddress: string | undefined,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const raw = headers["x-forwarded-for"];
    const xff = Array.isArray(raw) ? raw.join(",") : raw;
    if (typeof xff === "string" && xff.length > 0) {
      const parts = xff.split(",").map((p) => p.trim()).filter((p) => p.length > 0);
      const rightmost = parts[parts.length - 1];
      if (rightmost) return rightmost;
    }
  }
  return remoteAddress && remoteAddress.length > 0 ? remoteAddress : "unknown";
}

/**
 * Decide whether to admit a new public-feed WebSocket connection from `ip`.
 *
 * The `/feed` endpoint is unauthenticated by design (it only ever emits
 * `scope="world"` envelopes), so two caps prevent trivial socket-exhaustion
 * DoS:
 *
 * - `capTotal` bounds the global feed-subscriber count.
 * - `capPerIp` bounds connections from any single client IP.
 *
 * A cap value `<= 0` is treated as "no limit" so an accidental zero/negative
 * config does not silently deny all feed traffic. Operators who want to
 * disable the endpoint entirely should not bind the route in the first place.
 *
 * Returns `{ ok: true }` to admit, otherwise `{ ok: false, reason }` so
 * callers can distinguish global vs. per-IP refusal in close codes / logs.
 */
export type FeedAdmitResult =
  | { ok: true }
  | { ok: false; reason: "global-cap" | "per-ip-cap" };

export function canAcceptFeedConnection(
  ip: string,
  perIpCounts: ReadonlyMap<string, number>,
  totalCount: number,
  capPerIp: number,
  capTotal: number,
): FeedAdmitResult {
  if (capTotal > 0 && totalCount >= capTotal) return { ok: false, reason: "global-cap" };
  const perIp = perIpCounts.get(ip) ?? 0;
  if (capPerIp > 0 && perIp >= capPerIp) return { ok: false, reason: "per-ip-cap" };
  return { ok: true };
}

// ─── Hint Context Builder ────────────────────────────────────────────────────

export interface BuildHintContextInput {
  playerName: string;
  playerClass: string | null;
  inventory: string[];
  inCombat: boolean;
  hp: number;
  maxHp: number;
  roomMuddown: string | undefined;
  roomName: string;
  exits: string[];
  npcIds: string[];
  roomItemIds: string[];
  itemDefs: Map<string, ItemDefinition>;
  npcDefs: Map<string, NpcDefinition>;
}

/** Pure helper to build a HintContext from world/session data. */
export function buildHintContext(input: BuildHintContextInput): HintContext {
  const npcNames = input.npcIds
    .map(id => input.npcDefs.get(id)?.name)
    .filter((n): n is string => n != null);
  const roomItemNames = input.roomItemIds
    .map(id => input.itemDefs.get(id)?.name)
    .filter((n): n is string => n != null);
  const invNames = input.inventory
    .map(id => input.itemDefs.get(id)?.name ?? id);

  return {
    playerName: input.playerName,
    playerClass: input.playerClass,
    roomName: input.roomName,
    roomDescription: input.roomMuddown?.substring(0, 300) ?? "",
    exits: input.exits,
    npcs: npcNames,
    roomItems: roomItemNames,
    inventoryItems: invNames,
    inCombat: input.inCombat,
    hp: input.hp,
    maxHp: input.maxHp,
  };
}

/**
 * Sanitize text the server did not write (an LLM's description, a player's speech) for safe injection into MUDdown.
 * Collapses newlines to spaces, neutralizes container-block sequences,
 * breaks every inline markdown link (a zero-width space after each `]` that
 * precedes `(`), breaks every web address and autolink (a zero-width space
 * between `http`, `https` or `mailto` and its `:`), and puts a zero-width space before
 * a leading heading marker, code fence or section line, so that at line start it reads as a paragraph.
 */
export function sanitizeUntrustedText(text: string): string {
  const sanitized = text
    .replace(/\r?\n/g, " ")
    .replace(/:{3,}/g, (m) => "\u200b" + m)
    .replace(/\]\(/g, "]\u200b(")
    .replace(/(https?|mailto):/gi, "$1\u200b:")
    .trim();

  return sanitized.replace(/^(?=#+(?:\s|$)|`{3}|~{3}|<\/?(?:details|summary)\b)/i, "\u200b");
}

/** Sanitize an LLM-generated room description: see `sanitizeUntrustedText`. */
export function sanitizeRoomDescription(text: string): string {
  return sanitizeUntrustedText(text);
}

/**
 * Wrap a sanitized LLM impression in a blockquote for narrative delivery.
 */
export function buildNarrativeImpression(description: string): string {
  return description.split(/\r?\n/).map((line) => `> ${line}`).join("\n");
}

/**
 * Extract the narrative description paragraph from room MUDdown.
 * This is the text between the `# Title` line and the first `## ` section header.
 * Returns { text, startIdx, endIdx } or null if not found.
 */
export function extractNarrativeDescription(muddown: string): { text: string; startIdx: number; endIdx: number } | null {
  // Find the title line
  const titleMatch = muddown.match(/^# .+$/m);
  if (!titleMatch || titleMatch.index === undefined) return null;

  const afterTitle = titleMatch.index + titleMatch[0].length;

  // Find the first ## section header after the title (handle CRLF)
  const sectionRegex = /\r?\n## /;
  const sectionResult = sectionRegex.exec(muddown.substring(afterTitle));
  if (!sectionResult) return null;
  const sectionMatch = afterTitle + sectionResult.index;

  const text = muddown.substring(afterTitle, sectionMatch).trim();
  if (!text) return null;

  return { text, startIdx: afterTitle, endIdx: sectionMatch };
}

export function resolvePort(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) return 3300;
  const port = Number(raw);
  return port <= 65535 ? port : 3300;
}

// ─── Command Acknowledgement ─────────────────────────────────────────────────

export function ackableCommandId(msg: unknown): string | undefined {
  if (typeof msg !== "object" || msg === null) return undefined;
  if (!("type" in msg) || msg.type !== "command") return undefined;
  if (!("id" in msg) || typeof msg.id !== "string") return undefined;
  return msg.id.length >= 1 && msg.id.length <= 128 ? msg.id : undefined;
}

export function buildCommandAck(commandId: string): ServerMessage {
  return {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: "",
    meta: { commandId, commandDone: true },
  };
}
