// ─── WebSocket Close Codes ───────────────────────────────────────────────────

/** Close code sent by the server when a player explicitly quits. */
export const WS_CLOSE_QUIT = 4001;

/**
 * Close code sent by the server when an existing connection is being
 * displaced by a new login for the same character (e.g. the player opens
 * a second client with the same character). Clients receiving this code
 * MUST NOT auto-reconnect — the new connection is the active one.
 */
export const WS_CLOSE_DISPLACED = 4002;

// ─── Container Block Types ───────────────────────────────────────────────────

export type BlockType =
  | "room"
  | "npc"
  | "item"
  | "combat"
  | "dialogue"
  | "system"
  | "map"
  | "player";

// ─── Interactive Link Schemes ────────────────────────────────────────────────

export type LinkScheme = "cmd" | "go" | "item" | "npc" | "player" | "help" | "url";

export interface GameLink {
  scheme: LinkScheme;
  target: string;
  displayText: string;
}

// ─── Container Block Attributes ──────────────────────────────────────────────

export interface BlockAttributes {
  id?: string;
  [key: string]: string | number | boolean | undefined;
}

export interface RoomAttributes extends BlockAttributes {
  id: string;
  region?: string;
  lighting?: string;
  visited?: boolean;
  terrain?: string;
}

export interface NpcAttributes extends BlockAttributes {
  id: string;
  name: string;
  disposition?: string;
  hp?: number;
  "max-hp"?: number;
}

export interface ItemAttributes extends BlockAttributes {
  id: string;
  name: string;
  weight?: number;
  rarity?: string;
}

export interface CombatAttributes extends BlockAttributes {
  round?: number;
  initiative?: string;
}

export interface DialogueAttributes extends BlockAttributes {
  npc: string;
  mood?: string;
}

export interface SystemAttributes extends BlockAttributes {
  /** Free-form notification kind (welcome, who, inventory, hint, error, …). */
  type?: string;
  /**
   * Audience selector. `player` (default) means the single recipient session.
   * `world` means broadcast-eligible — every connected session plus subscribed
   * external feeds (Discord channel, IRC bridge, …).
   *
   * The forward-compatibility rule (unknown values fall back to `player`) is
   * enforced by transports, not by this type — see
   * `isWorldScopeEnvelope` in @muddown/discord-bridge for the canonical
   * implementation. SPECIFICATION.md §3.6 is the normative reference.
   */
  scope?: "player" | "world";
}

// ─── Parsed Block ────────────────────────────────────────────────────────────

export interface MUDdownBlock {
  type: BlockType | (string & {}); // string & {} allows x- extensions while preserving autocomplete
  attributes: BlockAttributes;
  content: string; // raw Markdown inside the block
  sections: Record<string, string>; // H2 sections parsed out
  links: GameLink[];
}

// ─── Wire Protocol ───────────────────────────────────────────────────────────

/** Wire-level inventory state sent in {@link ServerMessage}.meta.inventoryState. */
export interface WireInventoryState {
  items: Array<{ id: string; name: string; equippable: boolean; usable: boolean }>;
  equipped: Record<EquipSlot, { id: string; name: string } | null>;
}

export interface ServerMessage {
  v: 1;
  id: string;
  type: "room" | "combat" | "dialogue" | "system" | "narrative";
  timestamp: string;
  muddown: string;
  meta?: {
    inventoryState?: WireInventoryState; commandId?: string; commandDone?: true; ready?: true;
    styles?: StyleRange[][];   // for each line of muddown, ranges that carry colour or an OSC 8 link key
    mark?: MessageMark;
    table?: TableHints;
    continues?: string;        // id of the first envelope of the message this one carries on
    links?: LinkTable;         // records of the OSC 8 keys in `styles`
    presets?: LinkPresets;     // presets in force for the Markdown links in `muddown`
    [key: string]: unknown;
  };
}

type CommandMessage = { v: 1; id: string; type: "command"; timestamp: string; command: string; args?: string[] };
type InputMessage   = { v: 1; id: string; type: "input";   timestamp: string; command: string };
type PingMessage    = { v: 1; id: string; type: "ping";    timestamp: string };
export type ClientMessage = CommandMessage | InputMessage | PingMessage;

export type WireMessage = ServerMessage | ClientMessage;

// ─── MCP Resources ──────────────────────────────────────────────────────────

export type MCPResource =
  | "muddown://room/current"
  | "muddown://player/inventory"
  | "muddown://player/stats"
  | "muddown://world/map"
  | `muddown://help/${string}`;

// ─── Conformance Levels ──────────────────────────────────────────────────────

export type ConformanceLevel = "text" | "interactive" | "full";

// ─── Item System ─────────────────────────────────────────────────────────────

export type EquipSlot = "weapon" | "armor" | "accessory";

export interface ItemBase {
  id: string;
  name: string;
  description: string;
  weight: number;
  rarity: "common" | "uncommon" | "rare" | "legendary";
  fixed: boolean;
}

export type EquippableItem = { equippable: true; slot: EquipSlot; attackBonus?: number; damage?: string; acBonus?: number };
export type NonEquippableItem = { equippable: false; slot?: never; attackBonus?: never; damage?: never; acBonus?: never };

export type UsableItem = { usable: true; useEffect: string };
export type NonUsableItem = { usable: false; useEffect?: never };

export type ItemDefinition = ItemBase &
  (EquippableItem | NonEquippableItem) &
  (UsableItem | NonUsableItem);

export interface CombineRecipe {
  item1: string;
  item2: string;
  result: string;
  description: string;
}

// ─── NPC & Dialogue System ───────────────────────────────────────────────────

export interface NpcCombatStats {
  hp: number;
  maxHp: number;
  ac: number;
  attackBonus: number;
  damage: string;       // dice expression, e.g. "1d6+1"
  xp: number;
}

export const PLAYER_DEFAULTS = {
  hp: 20,
  maxHp: 20,
  ac: 10,
  attackBonus: 2,
  damage: "1d4",        // unarmed
} as const satisfies Omit<NpcCombatStats, "xp">;

/** Alias for anonymous guest defaults */
export const GUEST_DEFAULTS = PLAYER_DEFAULTS;

export interface DialogueResponse {
  text: string;
  next: string | null; // null = end conversation
}

export interface DialogueNode {
  text: string;           // NPC speech (rendered as blockquote)
  mood?: string;          // mood attribute for :::dialogue block
  narrative?: string;     // descriptive text after the speech
  responses: DialogueResponse[];
}

export interface NpcDefinition {
  id: string;
  name: string;
  description: string;
  location: string;       // room ID where this NPC resides
  backstory?: string;     // LLM context: personality, knowledge, history (enables freeform dialogue)
  dialogue: Record<string, DialogueNode>; // node-id → node ("start" is entry point)
  combat?: NpcCombatStats;
}

// ─── Character Classes ───────────────────────────────────────────────────────

export type CharacterClass = "warrior" | "mage" | "rogue" | "cleric";

export const CHARACTER_CLASSES: readonly CharacterClass[] = ["warrior", "mage", "rogue", "cleric"] as const;

export function isCharacterClass(value: unknown): value is CharacterClass {
  return typeof value === "string" && (CHARACTER_CLASSES as readonly string[]).includes(value);
}

export const CLASS_STATS: Record<CharacterClass, {
  hp: number;
  maxHp: number;
  ac: number;
  attackBonus: number;
  damage: string;
}> = {
  warrior: { hp: 25, maxHp: 25, ac: 12, attackBonus: 3, damage: "1d6+1" },
  mage:    { hp: 15, maxHp: 15, ac: 8,  attackBonus: 1, damage: "1d4" },
  rogue:   { hp: 18, maxHp: 18, ac: 11, attackBonus: 2, damage: "1d6" },
  cleric:  { hp: 20, maxHp: 20, ac: 10, attackBonus: 2, damage: "1d4+1" },
};

// ─── Account & Identity ──────────────────────────────────────────────────────

export const OAUTH_PROVIDERS = ["discord", "github", "microsoft", "google"] as const;
export type OAuthProvider = typeof OAUTH_PROVIDERS[number];

const OAUTH_PROVIDERS_SET: ReadonlySet<string> = new Set<string>(OAUTH_PROVIDERS);

export function isOAuthProvider(v: unknown): v is OAuthProvider {
  return typeof v === "string" && OAUTH_PROVIDERS_SET.has(v);
}

export interface AccountRecord {
  id: string;             // UUID (primary key)
  displayName: string;    // from provider or user-chosen
  displayNameOverridden: boolean; // true when user has customised their name
  createdAt: string;      // ISO 8601
  updatedAt: string;      // ISO 8601
}

export interface IdentityLinkRecord {
  accountId: string;      // FK → accounts
  provider: OAuthProvider;
  providerId: string;     // external user ID (unique per provider)
  providerUsername: string; // e.g., GitHub login
  // Discord bridge resume hint (identity_links.last_character_id).
  // Semantics are intentionally three-state:
  // - undefined: link has no Discord bridge state (e.g., non-Discord provider)
  // - null: Discord link exists and the character picker is open/no selection
  // - string: last selected character ID for Discord DM resume
  lastCharacterId?: string | null;
  linkedAt: string;       // ISO 8601
}

// ─── Character Persistence ───────────────────────────────────────────────────

export interface CharacterRecord {
  id: string;             // UUID (primary key)
  accountId: string;      // FK → accounts
  name: string;           // character name (unique per server)
  characterClass: CharacterClass;
  currentRoom: string;
  inventory: string[];    // item IDs
  equipped: Record<EquipSlot, string | null>;
  hp: number;
  maxHp: number;
  xp: number;
  createdAt: string;      // ISO 8601
  updatedAt: string;      // ISO 8601
}

export interface DefeatedNpcRecord {
  npcId: string;
  roomId: string;
  defeatedAt: string;     // ISO 8601
  respawnAt: string;      // ISO 8601
}

// ─── Entity Lifecycle Hooks ──────────────────────────────────────────────────

export type HookEvent =
  | "onCreate"            // entity first added to the world
  | "onReset"             // entity respawned / restored
  | "onContact";          // entity comes in contact with another (e.g., player enters room)

interface HookContextBase {
  entityId: string;       // the entity that owns this hook
  entityType: "npc" | "item" | "room";
  roomId: string;
}

export interface OnContactHookContext extends HookContextBase {
  event: "onContact";
  contactId: string;
  contactType: "player" | "npc" | "item";
}

export interface OnCreateHookContext extends HookContextBase {
  event: "onCreate";
}

export interface OnResetHookContext extends HookContextBase {
  event: "onReset";
}

export type HookContext = OnContactHookContext | OnCreateHookContext | OnResetHookContext;

// ─── Games Directory ─────────────────────────────────────────────────────────

export type CertificationTier = "verified" | "self-certified" | "listed";

/** The subset of CertificationTier that users may set directly. "verified" is system-only. */
export type UserSettableCertification = Exclude<CertificationTier, "verified">;

export type ServerProtocol = "websocket" | "telnet" | "mcp" | "other";

export interface GameServerRecord {
  id: string;                   // UUID (primary key)
  ownerId: string;              // FK → accounts
  name: string;                 // display name of the game/server
  description: string;          // short description
  hostname: string;             // connection hostname
  port: number | null;          // connection port (null for default)
  protocol: ServerProtocol;     // primary protocol
  websiteUrl: string | null;    // optional website link
  certification: CertificationTier;
  conformanceLevel: ConformanceLevel | null; // detected spec conformance level
  lastCheckAt: string | null;   // ISO 8601 — last automated check
  lastCheckResult: string | null; // JSON — compliance check details
  createdAt: string;            // ISO 8601
  updatedAt: string;            // ISO 8601
}

export type Color =
  | { kind: "palette"; index: number }   // 0–255
  | { kind: "rgb"; r: number; g: number; b: number };

export interface TextStyle {
  fg?: Color; bg?: Color;
  bold?: true; faint?: true; italic?: true; underline?: true;
  strike?: true; overline?: true; inverse?: true;
  link?: string;   // key of the OSC 8 hyperlink covering the text ("l1", "l2", … for each parser); its record, if it has one, is in the LinkTable of the line
}

export interface TextRun { text: string; style?: TextStyle }

/** A range of a line's text, in UTF-16 units, and the style that arrived with it. */
export interface StyleRange { start: number; length: number; style: TextStyle }

export interface MarkdownLink { destination: string; title?: string }

/** A styled range of a line's content text. Spans are in order and do not overlap. */
export interface MarkdownSpan {
  start: number; length: number;
  bold?: true; italic?: true; strike?: true; code?: true;   // set by Markdown
  link?: MarkdownLink;                                      // a Markdown link
  style?: TextStyle;                                        // what arrived from outside Markdown
}

export interface MarkdownCell { text: string; spans?: MarkdownSpan[] }
export type ColumnAlign = "left" | "center" | "right" | "none";

interface MarkdownLineBase { quote?: number; section?: number }
interface MarkdownTextLine extends MarkdownLineBase { text: string; spans?: MarkdownSpan[] }
type TaskState = "open" | "done";

/** One line a client shows, as VECTORS.md defines it. Depths count from 1 and are left out at 0. */
export type MarkdownLine =
  | (MarkdownLineBase & { kind: "blank" })
  | (MarkdownLineBase & { kind: "rule" })
  | (MarkdownTextLine & { kind: "paragraph" })
  | (MarkdownTextLine & { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6 })
  | (MarkdownTextLine & { kind: "item"; list: number; marker: "bullet"; task?: TaskState })
  | (MarkdownTextLine & { kind: "item"; list: number; marker: "ordered"; number: number; task?: TaskState })
  | (MarkdownTextLine & { kind: "continuation"; list: number })
  | (MarkdownTextLine & { kind: "code"; language?: string; first?: true })   // `first`: the first line of its code block; not in the vectors
  | (MarkdownLineBase & { kind: "tableHeader"; align: ColumnAlign[]; cells: MarkdownCell[] })
  | (MarkdownLineBase & { kind: "tableRow"; cells: MarkdownCell[] })
  | (MarkdownTextLine & { kind: "summary"; section: number; open?: true });

export interface TerminalMessage {
  v: 1;
  id: string;
  type: "terminal";
  timestamp: string;
  muddown: string;            // the same text as a fenced code block
  meta: {
    terminal: {
      lines: TextRun[][];
      prompt?: true;          // a single line that has no line end yet
      replaces?: string;      // id of the prompt message this one supersedes
      links?: LinkTable;      // records of the link keys the runs hold
    };
  };
}

/** Changes a message already shown. It never carries text. */
export interface UpdateMessage {
  v: 1;
  id: string;
  type: "update";
  timestamp: string;
  muddown: "";
  meta: {
    update: {
      target: string;           // id of the first envelope of the message
      mark?: MessageMark | "none";
      check?: number[];         // tasks of the message, counted from 1 across all its parts
      uncheck?: number[];
    };
  };
}

export type SessionMessage = ServerMessage | TerminalMessage | UpdateMessage;

export const MARK_NAMES = ["neutral", "ok", "info", "warn", "error", "busy"] as const;

/** One of MARK_NAMES, or a colour as six hexadecimal digits. */
export type MessageMark = string;

export interface TableHints {
  grid?: "none" | "rows" | "cols" | "all";
  stripes?: "none" | "rows";
  rowHeaders?: true;
}

export type LinkAction =
  | { kind: "send"; command: string }
  | { kind: "prompt"; text: string }
  | { kind: "local" }
  | { kind: "web"; url: string }
  | { kind: "mail"; url: string };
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
/** Presets by name, each a configuration as parsed JSON, with short names expanded only when the client reports COMPACT. Not yet checked. */
export type LinkPresets = { readonly [name: string]: unknown };
