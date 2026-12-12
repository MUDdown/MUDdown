import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { ClientMessage, ServerMessage, EquipSlot, NpcDefinition, DialogueNode, CharacterRecord, CharacterClass } from "@muddown/shared";
import { PLAYER_DEFAULTS, CLASS_STATS, WS_CLOSE_QUIT, WS_CLOSE_DISPLACED, CHARACTER_CLASSES } from "@muddown/shared";
import { loadWorld, type WorldMap } from "./world.js";
import {
  dirAliases, findItemByName, findNpcInRoom, findUnclaimedIndex,
  escapeMarkdownLinkLabel, linkDest, escapeDialogueText,
  resolveAttack, formatAttackLine, getPlayerAttackBonus, getPlayerDamage, getPlayerAc,
  resetPlayerAfterDefeat, stripHtmlComments, buildInventoryState, TokenBucket,
  getHelpEntry, helpEntries, buildHelpBlock, buildHelpTable, buildHintBlock, buildLoreBlock,
  buildWorldBroadcastBlock,
  isValidCommand, buildHintContext, extractNarrativeDescription,
  sanitizeRoomDescription, sanitizeUntrustedText, buildNarrativeImpression,
  buildTalkFillerMessages, buildStatsPayload,
  getClientIp, canAcceptFeedConnection,
  findDisplacedSessions, displaceSession, resolvePort, parseSeed, seedRandom, random,
  ackableCommandId, buildCommandAck,
} from "./helpers.js";
import { SqliteDatabase } from "./db/index.js";
import type { GameDatabase } from "./db/types.js";
import {
  handleAuthRoute, resolveTicket, setCorsHeaders,
  type OAuthConfig, type ProviderConfig,
} from "./auth.js";
import { handleGamesRoute } from "./games.js";
import { runComplianceChecks } from "./compliance.js";
import { fireHook, registerHook, createGreetingHook } from "./hooks.js";
import { getLlmConfig, isLlmConfigured, generateNpcDialogue, generateHint, generateRoomDescription, generateLoreAnswer, MAX_HISTORY_MESSAGES } from "./llm.js";
import type { ConversationMessage, GeneratedDialogue, LlmConfig, HintContext, RoomDescriptionContext, LoreContext } from "./llm.js";
import { LoreVectorStore, buildLoreCorpus } from "./vectorstore.js";

// ─── Player Session ──────────────────────────────────────────────────────────

interface CombatState {
  npcId: string;
  roomId: string;
  round: number;
  npcMaxHp: number;
}

interface PlayerSession {
  id: string;
  name: string;
  currentRoom: string;
  ws: WebSocket;
  inventory: string[]; // item IDs
  equipped: Record<EquipSlot, string | null>;
  hp: number;
  maxHp: number;
  combat: CombatState | null;
  characterId: string | null;  // DB character ID (null = anonymous guest)
  accountId: string | null;    // DB account ID (null = anonymous guest)
  characterClass: CharacterClass | null;
  baseAc: number;
  baseAttackBonus: number;
  baseDamage: string;
  xp: number;
  rateLimiter: TokenBucket;
  /** Active LLM conversation histories per NPC (npc-id → messages). Cleared on room change or disconnect. */
  npcConversations: Map<string, ConversationMessage[]>;
  llmRoomCallInFlight: boolean;
}

const RESPAWN_ROOM = "town-square";
const NPC_RESPAWN_MS = 20 * 60 * 1000; // 20 minutes
const SAVE_INTERVAL_MS = 60 * 1000;    // auto-save every 60 seconds

// Positive-integer env helper, used for both rate-limit and `/feed` tunables.
function envInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    console.warn(`[env] invalid ${key}=${raw} (must be a positive integer), using default ${fallback}`);
    return fallback;
  }
  return n;
}

// Non-negative-integer env helper for tunables where `0` is a documented
// "disable this cap" value (see `canAcceptFeedConnection`, which treats
// `cap <= 0` as unlimited). Keeps the strict-positive `envInt` for knobs
// where `0` would be a bug (e.g. token-bucket refill rates, ping intervals).
function envIntNonNeg(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    console.warn(`[env] invalid ${key}=${raw} (must be a non-negative integer), using default ${fallback}`);
    return fallback;
  }
  return n;
}

const RATE_LIMIT_BURST  = envInt("RATE_LIMIT_BURST", 20);
const RATE_LIMIT_REFILL = envInt("RATE_LIMIT_REFILL", 5);
console.log(`[rate-limit] burst=${RATE_LIMIT_BURST} refill=${RATE_LIMIT_REFILL}/s`);

const rawSeed = process.env.MUDDOWN_SEED;
const SEED = parseSeed(rawSeed);
if (SEED !== undefined) {
  seedRandom(SEED);
  console.log(`[seed] deterministic random seed=${SEED}`);
} else if (rawSeed !== undefined && rawSeed !== "") {
  console.warn(`[env] invalid MUDDOWN_SEED=${rawSeed} (must be an integer 0..4294967295), running unseeded`);
}

// Public `/feed` endpoint tunables. The endpoint is unauthenticated by design
// (only emits `scope="world"` envelopes) so caps prevent trivial socket
// exhaustion. Set FEED_TRUST_PROXY=1 only when running behind a reverse proxy
// that appends the real client IP to X-Forwarded-For; otherwise the header is
// ignored and the socket peer is used.
const FEED_CAP_PER_IP   = envIntNonNeg("FEED_CAP_PER_IP", 8);
const FEED_CAP_TOTAL    = envIntNonNeg("FEED_CAP_TOTAL", 100);
const FEED_PING_MS      = envInt("FEED_PING_MS", 30_000);
const FEED_TRUST_PROXY  = process.env.FEED_TRUST_PROXY === "1";

// ─── LLM Configuration ───────────────────────────────────────────────────────

const llmConfig: LlmConfig = getLlmConfig();
if (isLlmConfigured(llmConfig)) {
  console.log(`[llm] provider=${llmConfig.provider} model=${llmConfig.model}`);
} else {
  console.log("[llm] No LLM provider configured — NPCs will use static dialogue trees");
}

// ─── Shared NPC HP (for multi-player combat) ─────────────────────────────────

function getNpcHpKey(roomId: string, npcId: string): string {
  return `${roomId}:${npcId}`;
}

const npcHpMap = new Map<string, number>();

// ─── Server ──────────────────────────────────────────────────────────────────

const PORT = resolvePort(process.env.PORT);
const SERVER_STARTED_AT = Math.floor(Date.now() / 1000);
const world: WorldMap = loadWorld(process.env.MUDDOWN_WORLD_DIR || undefined);
const sessions = new Map<WebSocket, PlayerSession>();

// ── Lore Vector Store ──────────────────────────────────────────────────────

const loreStore = new LoreVectorStore();
try {
  const loreDocs = buildLoreCorpus(world);
  loreStore.index(loreDocs);
  console.log(`[lore] Indexed ${loreStore.size} documents for RAG search`);
} catch (err) {
  console.error("[lore] Failed to build or index lore corpus — lore command will return no results:", err);
}

// ── Database ───────────────────────────────────────────────────────────────

const DB_PATH = process.env.MUDDOWN_DB ?? "muddown.sqlite";
let db: GameDatabase;
try {
  db = new SqliteDatabase(DB_PATH);
} catch (err) {
  console.error(`Fatal: failed to open database at "${DB_PATH}". Check path, permissions, and disk space.`, err);
  process.exit(1);
}

// Restore persisted world state from DB (room items, NPC HP)
function restoreWorldState(): void {
  const savedRoomItems = db.getAllRoomItems();
  if (savedRoomItems.size > 0) {
    for (const [roomId, items] of savedRoomItems) {
      world.roomItems.set(roomId, items);
    }
  }

  const savedNpcHp = db.getAllNpcHp();
  for (const [key, hp] of savedNpcHp) {
    npcHpMap.set(key, hp);
  }

  // Remove defeated NPCs from room NPC lists
  const defeated = db.getDefeatedNpcs();
  for (const record of defeated) {
    const roomNpcList = world.roomNpcs.get(record.roomId);
    if (roomNpcList) {
      const idx = roomNpcList.indexOf(record.npcId);
      if (idx !== -1) roomNpcList.splice(idx, 1);
    }
  }
}

try {
  restoreWorldState();
} catch (err) {
  console.error("Fatal: failed to restore world state from database.", err);
  process.exit(1);
}

// ── NPC Respawn Timer ──────────────────────────────────────────────────────

function respawnDefeatedNpcs(): void {
  const now = new Date();
  const defeated = db.getDefeatedNpcs();
  for (const record of defeated) {
    if (new Date(record.respawnAt) <= now) {
      try {
        // Restore NPC to its home room
        const npc = world.npcDefs.get(record.npcId);
        if (npc) {
          const homeRoom = npc.location;
          const roomNpcList = world.roomNpcs.get(homeRoom) ?? [];
          if (!roomNpcList.includes(record.npcId)) {
            roomNpcList.push(record.npcId);
            world.roomNpcs.set(homeRoom, roomNpcList);
          }
          // Reset HP to max
          if (npc.combat) {
            const hpKey = getNpcHpKey(homeRoom, record.npcId);
            npcHpMap.delete(hpKey);
            db.removeNpcHp(homeRoom, record.npcId);
          }
          // Fire onReset hook
          fireHook({
            event: "onReset",
            entityId: record.npcId,
            entityType: "npc",
            roomId: homeRoom,
          });
        }
        db.removeDefeatedNpc(record.npcId);
        console.log(`Respawned NPC "${record.npcId}" in room "${npc?.location ?? record.roomId}"`);
      } catch (err) {
        console.error(`Failed to respawn NPC "${record.npcId}" in room "${record.roomId}":`, err);
      }
    }
  }
}

const respawnTimer = setInterval(respawnDefeatedNpcs, 60_000); // check every minute

// ── Register NPC greeting hooks ────────────────────────────────────────────

for (const [npcId, npc] of world.npcDefs) {
  const startNode = npc.dialogue["start"];
  if (startNode) {
    registerHook(
      "npc", npcId, "onContact",
      createGreetingHook(npcId, `:::dialogue{npc="${npcId}" mood="${startNode.mood ?? "neutral"}"}\n> **${npc.name}** says, "${escapeDialogueText(startNode.text)}"\n:::`),
    );
  }
}

// ── OAuth / OIDC Configuration ─────────────────────────────────────────────

const defaultCallbackUrl = `http://localhost:${PORT}/auth/callback`;

function buildProviderConfig(
  idVar: string, secretVar: string, callbackVar: string,
): ProviderConfig | undefined {
  const clientId = process.env[idVar];
  const clientSecret = process.env[secretVar];
  if ((clientId && !clientSecret) || (!clientId && clientSecret)) {
    const missing = clientId ? secretVar : idVar;
    console.warn(
      `OAuth config incomplete: ${missing} is not set. ` +
      `Both ${idVar} and ${secretVar} must be set to enable this provider.`
    );
  }
  if (!clientId || !clientSecret) return undefined;
  return {
    clientId,
    clientSecret,
    callbackUrl: process.env[callbackVar] || defaultCallbackUrl,
  };
}

const oauthConfig: OAuthConfig = {};

const discordCfg = buildProviderConfig("DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_CALLBACK_URL");
if (discordCfg) oauthConfig.discord = discordCfg;

const githubCfg = buildProviderConfig("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_CALLBACK_URL");
if (githubCfg) oauthConfig.github = githubCfg;

const microsoftCfg = buildProviderConfig("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "MICROSOFT_CALLBACK_URL");
if (microsoftCfg) oauthConfig.microsoft = microsoftCfg;

const googleCfg = buildProviderConfig("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CALLBACK_URL");
if (googleCfg) oauthConfig.google = googleCfg;

const configuredProviders = Object.keys(oauthConfig);
if (configuredProviders.length === 0) {
  console.warn("No OAuth/OIDC providers configured — players will connect as anonymous guests.");
  console.warn("Set DISCORD_CLIENT_ID/SECRET, GITHUB_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/SECRET, or GOOGLE_CLIENT_ID/SECRET to enable authentication.");
} else {
  console.log(`OAuth/OIDC providers configured: ${configuredProviders.join(", ")}`);
  // Warn about missing callback URLs in production
  if (discordCfg && !process.env.DISCORD_CALLBACK_URL) {
    console.warn(`DISCORD_CALLBACK_URL not set — defaulting to ${defaultCallbackUrl} (set this in production).`);
  }
  if (githubCfg && !process.env.GITHUB_CALLBACK_URL) {
    console.warn(`GITHUB_CALLBACK_URL not set — defaulting to ${defaultCallbackUrl} (set this in production).`);
  }
  if (microsoftCfg && !process.env.MICROSOFT_CALLBACK_URL) {
    console.warn(`MICROSOFT_CALLBACK_URL not set — defaulting to ${defaultCallbackUrl} (set this in production).`);
  }
  if (googleCfg && !process.env.GOOGLE_CALLBACK_URL) {
    console.warn(`GOOGLE_CALLBACK_URL not set — defaulting to ${defaultCallbackUrl} (set this in production).`);
  }
}

const hasAnyProvider = configuredProviders.length > 0;

// ── HTTP + WebSocket Server ────────────────────────────────────────────────

const server = createServer((req, res) => {
  const handleRequest = async (): Promise<void> => {
    // Handle auth routes if any OAuth providers are configured (CORS handled inside handleAuthRoute)
    // Always allow /auth/providers and /auth/me so the client can discover provider availability
    // and check login state even when no providers are configured locally.
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if ((hasAnyProvider || url.pathname === "/auth/providers" || url.pathname === "/auth/me") && await handleAuthRoute(req, res, oauthConfig, db)) {
      return;
    }

    // CORS for non-auth routes
    setCorsHeaders(req, res);

    // Games directory API
    if (await handleGamesRoute(req, res, db)) return;

    // Health check
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", players: sessions.size }));
      return;
    }

    // MSSP / listing stats (consumed by the telnet bridge to fill in
    // MSSP variables advertised to crawlers). Counts are derived from
    // the loaded world; `levels` is 0 until a level system ships.
    if (url.pathname === "/stats") {
      const payload = buildStatsPayload({
        players: sessions.size,
        uptime: SERVER_STARTED_AT,
        rooms: world.rooms,
        itemDefsSize: world.itemDefs.size,
        npcDefsSize: world.npcDefs.size,
        helpfilesCount: Object.keys(helpEntries).length,
        classesCount: CHARACTER_CLASSES.length,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  };

  handleRequest().catch((err) => {
    console.error("HTTP request error:", err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Internal server error.");
    }
  });
});

const wss = new WebSocketServer({ noServer: true });

// Public read-only feed: a separate WS server on the same HTTP listener,
// dispatched by URL path so gameplay clients on `/` and feed subscribers
// on `/feed` share TLS termination, port allocation, and process lifecycle.
const feedWss = new WebSocketServer({ noServer: true });
const feedSubscribers = new Set<WebSocket>();
const feedPerIpCounts = new Map<string, number>();

server.on("upgrade", (req: IncomingMessage, socket, head) => {
  let pathname = "/";
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    pathname = url.pathname;
  } catch {
    // Malformed URL — fall through to gameplay path. The gameplay handler
    // tolerates parse failures and proceeds as a guest session, which is
    // the existing behavior we want to preserve here.
  }

  if (pathname === "/feed") {
    feedWss.handleUpgrade(req, socket, head, (ws) => {
      feedWss.emit("connection", ws, req);
    });
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

server.listen(PORT, () => {
  const address = server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : PORT;
  console.log(`MUDdown server listening on http://localhost:${boundPort}`);
  console.log(`WebSocket endpoint: ws://localhost:${boundPort}`);
  console.log(`[feed] capPerIp=${FEED_CAP_PER_IP} capTotal=${FEED_CAP_TOTAL} pingMs=${FEED_PING_MS} trustProxy=${FEED_TRUST_PROXY}`);
});

// ─── Public Read-Only Feed (`/feed`) ─────────────────────────────────────────

feedWss.on("connection", (ws, req: IncomingMessage) => {
  const ip = getClientIp(req.headers, req.socket.remoteAddress, FEED_TRUST_PROXY);

  const admit = canAcceptFeedConnection(
    ip,
    feedPerIpCounts,
    feedSubscribers.size,
    FEED_CAP_PER_IP,
    FEED_CAP_TOTAL,
  );
  if (!admit.ok) {
    // 1013 "Try Again Later" is the closest standard close code to a soft
    // capacity refusal. Per-IP and global use the same code; the reason
    // string disambiguates for operators reading logs.
    //
    // Attach an error listener BEFORE close(): if the cap-rejected socket
    // hits a transport error during the close handshake (most plausible
    // precisely under the DoS load that triggered the cap), an unhandled
    // 'error' event would crash the process. Swallowing here is safe —
    // the connection is already being closed.
    ws.on("error", () => { /* ignore — already closing */ });
    ws.close(1013, admit.reason);
    return;
  }

  feedSubscribers.add(ws);
  feedPerIpCounts.set(ip, (feedPerIpCounts.get(ip) ?? 0) + 1);

  // Read-only by construction: any data frame from a feed client is a
  // protocol violation. Close with 1003 (Unsupported Data) so clients
  // get a clear signal rather than silent drops.
  ws.on("message", () => {
    console.warn(`[feed] read-only violation from ${ip}, closing 1003`);
    try { ws.close(1003, "feed is read-only"); } catch { /* ignore */ }
  });

  // 30s ping/pong keepalive: terminate sockets that miss a pong so dead
  // peers don't pin a slot against the cap.
  let alive = true;
  ws.on("pong", () => { alive = true; });
  const pingTimer = setInterval(() => {
    if (!alive) {
      try { ws.terminate(); } catch { /* ignore */ }
      return;
    }
    alive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }, FEED_PING_MS);
  pingTimer.unref();

  // The `ws` library emits both `error` and `close` when a transport
  // error tears down a socket. Both handlers must run cleanup, but the
  // per-IP decrement is not idempotent — without this guard, an error on
  // one of two connections from the same IP would drop the count 2 → 0
  // and effectively double that IP's quota until restart.
  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(pingTimer);
    feedSubscribers.delete(ws);
    const next = (feedPerIpCounts.get(ip) ?? 1) - 1;
    if (next <= 0) feedPerIpCounts.delete(ip);
    else feedPerIpCounts.set(ip, next);
  };
  ws.on("close", cleanup);
  ws.on("error", cleanup);
});

wss.on("connection", (ws, req: IncomingMessage) => {
  // Authenticate via short-lived single-use ticket: ws://host/?ticket=...
  let character: CharacterRecord | undefined;
  let ticket: string | undefined;
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    ticket = url.searchParams.get("ticket") ?? undefined;
  } catch (err) {
    console.warn("Failed to parse WebSocket URL:", err);
    // Proceed as guest
  }

  if (ticket) {
    const characterId = resolveTicket(ticket);
    if (characterId) {
      character = db.getCharacterById(characterId);
      if (!character) {
        console.warn(`Character referenced by ticket not found [ticket=${ticket}] [characterId=${characterId}]`);
      }
    }
  }

  const rateLimiter = new TokenBucket(RATE_LIMIT_BURST, RATE_LIMIT_REFILL);
  const session: PlayerSession = character
    ? {
        id: randomUUID(),
        name: character.name,
        currentRoom: character.currentRoom,
        ws,
        inventory: [...character.inventory],
        equipped: { ...character.equipped },
        hp: character.hp,
        maxHp: character.maxHp,
        combat: null,
        characterId: character.id,
        accountId: character.accountId,
        characterClass: character.characterClass,
        baseAc: CLASS_STATS[character.characterClass].ac,
        baseAttackBonus: CLASS_STATS[character.characterClass].attackBonus,
        baseDamage: CLASS_STATS[character.characterClass].damage,
        xp: character.xp,
        rateLimiter,
        npcConversations: new Map(),
        llmRoomCallInFlight: false,
      }
    : {
        id: randomUUID(),
        name: `Adventurer-${Math.floor(random() * 9000) + 1000}`,
        currentRoom: RESPAWN_ROOM,
        ws,
        inventory: [],
        equipped: { weapon: null, armor: null, accessory: null },
        hp: PLAYER_DEFAULTS.hp,
        maxHp: PLAYER_DEFAULTS.maxHp,
        combat: null,
        characterId: null,
        accountId: null,
        characterClass: null,
        baseAc: PLAYER_DEFAULTS.ac,
        baseAttackBonus: PLAYER_DEFAULTS.attackBonus,
        baseDamage: PLAYER_DEFAULTS.damage,
        xp: 0,
        rateLimiter,
        npcConversations: new Map(),
        llmRoomCallInFlight: false,
      };
  sessions.set(ws, session);

  // Evict any stale session for the same character (e.g., reconnect before
  // the old WebSocket's close event fires, or a second client logging in
  // with the same character) so the player doesn't see themselves listed
  // as "also here." We close with a dedicated WS_CLOSE_DISPLACED code so
  // the displaced client knows not to auto-reconnect (otherwise the two
  // clients ping-pong evicting each other, or the displaced client would
  // silently fall back to a guest session).
  for (const match of findDisplacedSessions(sessions, ws, session.characterId)) {
    displaceSession(match, {
      save: saveCharacterSession,
      deleteFromRegistry: (existingWs) => sessions.delete(existingWs),
      notify: (existingWs) => send(existingWs, {
        v: 1,
        id: randomUUID(),
        type: "system",
        timestamp: new Date().toISOString(),
        muddown:
          ":::system{type=\"notification\" scope=\"player\"}\n" +
          "Your character was claimed by another connection. This session is closing.\n" +
          ":::",
      }),
      close: (existingWs) => existingWs.close(WS_CLOSE_DISPLACED, "displaced"),
      onSaveFailed: (existing) => console.error(
        `[displace] failed to save displaced character before eviction ` +
        `[characterId=${existing.characterId}] [name=${existing.name}] ` +
        `[room=${existing.currentRoom}] — recent progress may be lost`,
      ),
    });
  }

  // Send welcome
  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: `:::system{type="welcome"}
**Welcome to Northkeep**, ${session.name}!

Type commands or click links to explore. Try: \`look\`, \`go north\`, \`help\`
:::`,
  });

  // Send initial room
  sendRoom(ws, session.currentRoom, session).catch((err) => {
    console.error(`sendRoom failed [room=${session.currentRoom}]:`, err instanceof Error ? err.message : err);
    send(ws, systemMessage("Failed to load the room. Try `look` to retry."));
  });
  sendInventoryState(ws, session, true);

  let lastThrottleNoticeAt = 0;

  ws.on("message", (data) => {
    // Rate-limit incoming commands
    if (!session.rateLimiter.consume()) {
      const now = Date.now();
      if (now - lastThrottleNoticeAt >= 5000) {
        lastThrottleNoticeAt = now;
        console.warn(`[rate-limit] throttled session ${session.id} (player: ${session.name})`);
        send(ws, systemMessage("You're sending commands too quickly. Slow down a bit."));
      }
      return;
    }

    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(data));
    } catch (err) {
      console.warn(`Invalid JSON from player ${session.name}:`, String(data).slice(0, 200), err);
      send(ws, systemMessage("Could not understand that command."));
      return;
    }
    const ackId = ackableCommandId(msg);
    handleCommand(ws, msg).catch((err) => {
      console.error(
        `Command error [player=${session.name}] [characterId=${session.characterId ?? "guest"}] [command=${"command" in msg ? msg.command : "(ping)"}]:`,
        err,
      );
      send(ws, systemMessage("An internal error occurred."));
    }).finally(() => {
      if (ackId !== undefined) send(ws, buildCommandAck(ackId));
    });
  });

  ws.on("close", () => {
    const s = sessions.get(ws);
    if (s?.characterId) {
      saveCharacterSession(s);
    }
    sessions.delete(ws);
  });

  ws.on("error", (err) => {
    const s = sessions.get(ws);
    console.warn(`WebSocket error [player=${s?.name ?? "unknown"}]:`, err.message);
    // ws.on("close") fires immediately after and handles session cleanup
  });
});

// ─── Command Handling ────────────────────────────────────────────────────────

async function handleCommand(ws: WebSocket, msg: ClientMessage): Promise<void> {
  const session = sessions.get(ws);
  if (!session) return;

  // Keepalive and input-only messages — no command to dispatch.
  if (msg.type === "ping" || msg.type === "input") return;

  const raw = ("command" in msg ? msg.command : "").trim().toLowerCase();
  const [verb, ...rest] = raw.split(/\s+/);
  const arg = rest.join(" ");

  switch (verb) {
    case "go":
    case "north":
    case "south":
    case "east":
    case "west":
    case "up":
    case "down":
    case "northeast":
    case "northwest":
    case "southeast":
    case "southwest":
    case "n":
    case "s":
    case "e":
    case "w":
    case "u":
    case "d":
    case "ne":
    case "nw":
    case "se":
    case "sw": {
      const direction = verb === "go" ? (dirAliases[arg] ?? arg) : (dirAliases[verb] ?? verb);
      move(ws, session, direction);
      break;
    }
    case "look":
    case "l":
      sendRoom(ws, session.currentRoom, session).catch((err) => {
        console.error(`sendRoom failed [room=${session.currentRoom}]:`, err instanceof Error ? err.message : err);
        send(ws, systemMessage("Failed to load the room. Try `look` to retry."));
      });
      break;
    case "help":
      sendHelp(ws, arg || undefined);
      break;
    case "say": {
      broadcast(session, arg);
      break;
    }
    case "who":
      sendWho(ws);
      break;
    case "examine": {
      sendExamine(ws, session, arg);
      break;
    }
    case "get":
    case "take": {
      handleGet(ws, session, arg);
      break;
    }
    case "drop": {
      handleDrop(ws, session, arg);
      break;
    }
    case "inventory":
    case "inv":
    case "i": {
      sendInventory(ws, session);
      break;
    }
    case "equip": {
      handleEquip(ws, session, arg);
      break;
    }
    case "unequip": {
      handleUnequip(ws, session, arg);
      break;
    }
    case "use": {
      handleUse(ws, session, arg);
      break;
    }
    case "combine": {
      handleCombine(ws, session, arg);
      break;
    }
    case "talk": {
      await handleTalk(ws, session, arg);
      break;
    }
    case "attack": {
      handleAttack(ws, session, arg);
      break;
    }
    case "flee": {
      handleFlee(ws, session);
      break;
    }
    case "hint": {
      await handleHint(ws, session);
      break;
    }
    case "lore":
    case "ask": {
      await handleLore(ws, session, arg);
      break;
    }
    case "quit":
    case "exit": {
      const saved = session.characterId ? saveCharacterSession(session) : false;
      session.characterId = null; // prevent duplicate save in ws.on("close")
      const farewell = saved
        ? "Farewell, adventurer. Your progress has been saved."
        : "Farewell, adventurer.";
      send(ws, systemMessage(farewell));
      ws.close(WS_CLOSE_QUIT, "quit");
      break;
    }
    default:
      send(ws, systemMessage(`Unknown command: \`${verb}\`. Type \`help\` for a list of commands.`));
  }
}

function move(ws: WebSocket, session: PlayerSession, direction: string): void {
  if (session.combat) {
    send(ws, systemMessage("You're in combat! Use `flee` to escape or `attack` to fight."));
    return;
  }

  const exits = world.connections.get(session.currentRoom);
  const targetRoom = exits?.[direction];

  if (!targetRoom) {
    send(ws, systemMessage(`You can't go **${direction}** from here.`));
    return;
  }

  if (!world.rooms.has(targetRoom)) {
    send(ws, systemMessage("That path leads somewhere not yet built..."));
    return;
  }

  // Notify others in old room
  broadcastToRoom(session.currentRoom, session, `*${session.name} heads ${direction}.*`);

  session.currentRoom = targetRoom;
  session.npcConversations.clear();

  // Notify others in new room
  broadcastToRoom(session.currentRoom, session, `*${session.name} arrives.*`);

  sendRoom(ws, session.currentRoom, session).catch((err) => {
    console.error(`sendRoom failed [room=${session.currentRoom}]:`, err instanceof Error ? err.message : err);
    send(ws, systemMessage("Failed to load the room. Try `look` to retry."));
  });

  // Fire onContact hooks for NPCs in the new room
  const roomNpcIds = world.roomNpcs.get(targetRoom) ?? [];
  for (const npcId of roomNpcIds) {
    const results = fireHook({
      event: "onContact",
      entityId: npcId,
      entityType: "npc",
      contactId: session.characterId ?? session.id,
      contactType: "player",
      roomId: targetRoom,
    });
    for (const result of results) {
      if (result.message) {
        send(ws, {
          v: 1, id: randomUUID(), type: "dialogue",
          timestamp: new Date().toISOString(), muddown: result.message,
        });
      }
      if (result.broadcast) {
        broadcastToRoom(targetRoom, session, result.broadcast);
      }
    }
  }
}

// ─── Dynamic Room Descriptions ───────────────────────────────────────────────

/**
 * Attempt to generate an LLM atmospheric impression for the room.
 * Returns a sanitized description string, or null to skip.
 */
async function tryDynamicDescription(
  muddown: string,
  roomId: string,
  room: import("./world.js").Room,
  session: PlayerSession,
): Promise<string | null> {
  if (session.llmRoomCallInFlight) return null;
  session.llmRoomCallInFlight = true;
  try {
    const narrative = extractNarrativeDescription(muddown);
    if (!narrative) return null;

    // Build room title from MUDdown
    const titleMatch = muddown.match(/^# (.+)$/m);
    const roomName = titleMatch?.[1] ?? roomId;

    // Gather context
    const exits = Object.keys(world.connections.get(roomId) ?? {});
    const inventoryNames = session.inventory
      .map((id) => world.itemDefs.get(id)?.name)
      .filter((n): n is string => !!n);
    const equippedNames: string[] = [];
    for (const slot of ["weapon", "armor", "accessory"] as const) {
      const id = session.equipped[slot];
      if (id) {
        const def = world.itemDefs.get(id);
        if (def) equippedNames.push(`${def.name} (${slot})`);
      }
    }

    const ctx: RoomDescriptionContext = {
      roomId,
      roomName,
      staticDescription: narrative.text,
      lighting: room.attributes.lighting ?? "normal",
      region: room.attributes.region ?? "unknown",
      exits,
      playerName: session.name,
      playerClass: session.characterClass,
      hp: session.hp,
      maxHp: session.maxHp,
      inventoryItems: inventoryNames,
      equippedItems: equippedNames,
      inCombat: session.combat !== null,
    };

    const result = await generateRoomDescription(llmConfig, ctx);
    if (!result) return null;

    // Sanitize: neutralize block-closing sequences and normalize whitespace
    const safe = sanitizeRoomDescription(result.description);
    if (!safe) return null;

    return safe;
  } catch (err) {
    console.error(`tryDynamicDescription failed for room "${roomId}":`, err instanceof Error ? err.message : err);
    return null;
  } finally {
    session.llmRoomCallInFlight = false;
  }
}

async function sendRoom(ws: WebSocket, roomId: string, session?: PlayerSession): Promise<void> {
  const room = world.rooms.get(roomId);
  if (!room) {
    send(ws, systemMessage("You are nowhere. This shouldn't happen."));
    return;
  }

  // Dynamically build the Items section from room state
  const roomItemIds = world.roomItems.get(roomId) ?? [];
  const itemLines: string[] = [];
  for (const id of roomItemIds) {
    const def = world.itemDefs.get(id);
    if (!def) {
      console.warn(`Unknown item ID "${id}" in room "${roomId}"`);
      continue;
    }
    itemLines.push(`- [${def.name}](item:${def.id})`);
  }

  // Append other players in the room
  const othersHere = [...sessions.values()]
    .filter((s) => s.currentRoom === roomId && s.ws !== ws)
    .map((s) => `- [@${s.name}](player:${s.id}) is here.`);

  let muddown = stripHtmlComments(room.muddown);

  // Replace or inject dynamic Items section using header-boundary slicing
  const itemsHeaderIdx = muddown.indexOf("\n## Items\n");
  if (itemLines.length > 0) {
    const itemsBlock = "## Items\n" + itemLines.join("\n");
    if (itemsHeaderIdx !== -1) {
      // Find the end of the Items section: next ## header or closing :::
      const afterHeader = itemsHeaderIdx + 1; // skip the leading \n
      const nextHeaderIdx = muddown.indexOf("\n## ", afterHeader + 9); // after "## Items\n"
      const closingIdx = muddown.indexOf("\n:::", afterHeader);
      let sectionEnd: number;
      if (nextHeaderIdx !== -1 && (closingIdx === -1 || nextHeaderIdx < closingIdx)) {
        sectionEnd = nextHeaderIdx + 1; // include the \n, position at start of next ##
      } else if (closingIdx !== -1) {
        sectionEnd = closingIdx + 1; // include the \n, position at :::
      } else {
        sectionEnd = muddown.length;
      }
      muddown = muddown.substring(0, afterHeader) + itemsBlock + "\n" + muddown.substring(sectionEnd);
    } else {
      // No existing Items section — insert before closing :::
      const closingIdx = muddown.lastIndexOf("\n:::");
      if (closingIdx !== -1) {
        muddown = muddown.substring(0, closingIdx) + "\n\n" + itemsBlock + muddown.substring(closingIdx);
      } else {
        muddown += "\n\n" + itemsBlock;
      }
    }
  } else if (itemsHeaderIdx !== -1) {
    // Remove Items section since room has no items left
    const afterHeader = itemsHeaderIdx + 1;
    const nextHeaderIdx = muddown.indexOf("\n## ", afterHeader + 9);
    const closingIdx = muddown.indexOf("\n:::", afterHeader);
    let sectionEnd: number;
    if (nextHeaderIdx !== -1 && (closingIdx === -1 || nextHeaderIdx < closingIdx)) {
      sectionEnd = nextHeaderIdx; // keep the \n as separator
    } else if (closingIdx !== -1) {
      sectionEnd = closingIdx; // keep the \n before :::
    } else {
      sectionEnd = muddown.length;
    }
    muddown = muddown.substring(0, itemsHeaderIdx) + muddown.substring(sectionEnd);
  }

  // Inject other players into the ## Present section
  if (othersHere.length > 0) {
    const playerLines = othersHere.join("\n");
    const presentHeaderIdx = muddown.indexOf("\n## Present\n");
    if (presentHeaderIdx !== -1) {
      // Find the end of the Present section: next ## header or closing :::
      const afterPresent = presentHeaderIdx + 1; // skip leading \n
      const presentContentStart = afterPresent + "## Present\n".length;
      const nextHdrIdx = muddown.indexOf("\n## ", presentContentStart);
      const closingIdx = muddown.indexOf("\n:::", presentContentStart);
      let presentEnd: number;
      if (nextHdrIdx !== -1 && (closingIdx === -1 || nextHdrIdx < closingIdx)) {
        presentEnd = nextHdrIdx;
      } else if (closingIdx !== -1) {
        presentEnd = closingIdx;
      } else {
        presentEnd = muddown.length;
      }
      // Append player lines to existing Present content
      const existingContent = muddown.substring(presentContentStart, presentEnd);
      const trimmed = existingContent.trimEnd();
      muddown = muddown.substring(0, presentContentStart) + trimmed + "\n" + playerLines + "\n" + muddown.substring(presentEnd);
    } else {
      // No Present section — insert one before closing :::
      const presentBlock = "\n\n## Present\n\n" + playerLines;
      muddown = muddown.replace(/\n:::\s*$/, presentBlock + "\n:::");
    }
  }

  // Send static room immediately — player never waits
  send(ws, { v: 1, id: randomUUID(), type: "room", timestamp: new Date().toISOString(), muddown, meta: { room_id: roomId, region: room.attributes.region } });

  // Attempt LLM enrichment and send as a separate narrative blockquote
  if (session && isLlmConfigured(llmConfig)) {
    const impression = await tryDynamicDescription(muddown, roomId, room, session);
    if (impression && session.currentRoom === roomId) {
      const narrativeMd = buildNarrativeImpression(impression);
      send(ws, { v: 1, id: randomUUID(), type: "narrative", timestamp: new Date().toISOString(), muddown: narrativeMd, meta: { room_id: roomId, region: room.attributes.region } });
    }
  }
}

function sendHelp(ws: WebSocket, command?: string): void {
  if (command) {
    const entry = getHelpEntry(command);
    if (!entry) {
      send(ws, systemMessage(`Unknown command: \`${command}\`. Type \`help\` for a list of commands.`));
      return;
    }
    send(ws, {
      v: 1,
      id: randomUUID(),
      type: "system",
      timestamp: new Date().toISOString(),
      muddown: buildHelpBlock(entry),
    });
    return;
  }

  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: buildHelpTable(helpEntries),
  });
}

// ─── Static Hint Fallback ────────────────────────────────────────────────────

const STATIC_HINTS = [
  "Try talking to NPCs — they often have useful information. Use `talk <npc>` to start a conversation.",
  "Exploring new rooms often reveals items and NPCs. Check the exits and head somewhere you haven't been.",
  "Items on the ground can be picked up with `get <item>`. Use `examine <item>` to learn more about them.",
  "Some items can be combined together. Try `combine <item> with <item>` if you have interesting pieces.",
  "Use `inventory` to see what you're carrying and what's equipped.",
  "Equipping weapons and armor improves your combat stats. Use `equip <item>` to gear up.",
];

async function handleHint(ws: WebSocket, session: PlayerSession): Promise<void> {
  if (isLlmConfigured(llmConfig)) {
    const room = world.rooms.get(session.currentRoom);

    const ctx: HintContext = buildHintContext({
      playerName: session.name,
      playerClass: session.characterClass,
      inventory: session.inventory,
      inCombat: session.combat !== null,
      hp: session.hp,
      maxHp: session.maxHp,
      roomMuddown: room?.muddown,
      roomName: getRoomName(session.currentRoom),
      exits: Object.keys(world.connections.get(session.currentRoom) ?? {}),
      npcIds: world.roomNpcs.get(session.currentRoom) ?? [],
      roomItemIds: world.roomItems.get(session.currentRoom) ?? [],
      itemDefs: world.itemDefs,
      npcDefs: world.npcDefs,
    });

    const result = await generateHint(llmConfig, ctx);
    if (result) {
      // A backtick or line end would break the code span each command is shown in.
      const validCommands = result.suggestedCommands.filter((c) => isValidCommand(c) && !/[`\r\n]/.test(c));
      send(ws, {
        v: 1,
        id: randomUUID(),
        type: "system",
        timestamp: new Date().toISOString(),
        muddown: buildHintBlock(sanitizeUntrustedText(result.hint), validCommands),
      });
      return;
    }
    // LLM failed — fall through to static hints
    console.warn(`[hint] LLM hint generation failed for player="${session.name}" room="${session.currentRoom}" — using static fallback`);
  }

  // Static fallback
  const hint = STATIC_HINTS[Math.floor(random() * STATIC_HINTS.length)];
  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: buildHintBlock("I'm having trouble thinking right now. Here's a general tip instead:\n\n" + hint, []),
  });
}

// ─── Lore (RAG) ──────────────────────────────────────────────────────────────

const LORE_TOP_K = 5;

async function handleLore(ws: WebSocket, session: PlayerSession, query: string): Promise<void> {
  if (!query) {
    send(ws, systemMessage("Ask a question about the game world. Usage: `lore <question>`\n\nExamples: `lore who is the priestess?`, `lore where can I find a weapon?`"));
    return;
  }

  try {
    const results = loreStore.search(query, LORE_TOP_K);

    if (results.length === 0) {
      send(ws, {
        v: 1,
        id: randomUUID(),
        type: "system",
        timestamp: new Date().toISOString(),
        muddown: buildLoreBlock("I don't have any information about that. Try asking about places, characters, items, or game commands.", []),
      });
      return;
    }

    // Try LLM-synthesized answer
    if (isLlmConfigured(llmConfig)) {
      const ctx: LoreContext = {
        query,
        relevantDocuments: results.map(r => ({
          title: r.document.title,
          content: r.document.content,
          category: r.document.category,
        })),
        playerName: session.name,
        playerClass: session.characterClass,
      };

      const answer = await generateLoreAnswer(llmConfig, ctx);
      if (answer) {
        const sources = results.slice(0, 3).map(r => r.document.title);
        send(ws, {
          v: 1,
          id: randomUUID(),
          type: "system",
          timestamp: new Date().toISOString(),
          muddown: buildLoreBlock(sanitizeUntrustedText(answer.answer), sources),
        });
        return;
      }
      console.warn(`[lore] LLM synthesis failed for query="${query}" — using excerpt fallback`);
    }

    // Fallback: show retrieved excerpts directly
    const excerpts = results.slice(0, 3).map(r => {
      const snippet = r.document.content.length > 200
        ? r.document.content.substring(0, 200) + "…"
        : r.document.content;
      return `**${r.document.title}** *(${r.document.category})*\n${snippet}`;
    });
    send(ws, {
      v: 1,
      id: randomUUID(),
      type: "system",
      timestamp: new Date().toISOString(),
      muddown: buildLoreBlock(excerpts.join("\n\n"), []),
    });
  } catch (err) {
    console.error(`[lore] search failed for query="${query}":`, err);
    send(ws, systemMessage("The lorekeeper is unavailable right now. Try `look` to explore your surroundings, or `help` for a list of commands."));
  }
}

function sendWho(ws: WebSocket): void {
  const players = [...sessions.values()].map(
    (s) => `- [@${s.name}](player:${s.id}) — *${world.rooms.get(s.currentRoom)?.attributes.id ?? "unknown"}*`
  );
  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: `:::system{type="who"}
# Who's Online

${players.join("\n")}
:::`,
  });
}

function sendExamine(ws: WebSocket, session: PlayerSession, target: string): void {
  if (!target) {
    send(ws, systemMessage("Examine what?"));
    return;
  }

  // Check inventory first, then room items
  const allItems = [...session.inventory, ...(world.roomItems.get(session.currentRoom) ?? [])];
  const def = findItemByName(target, allItems, world.itemDefs);
  if (def) {
    const tags: string[] = [];
    if (def.fixed) tags.push("fixed");
    if (def.equippable) tags.push(`equippable (${def.slot})`);
    if (def.usable) tags.push("usable");
    const tagLine = tags.length > 0 ? `\n*${tags.join(" · ")}*` : "";
    send(ws, {
      v: 1,
      id: randomUUID(),
      type: "narrative",
      timestamp: new Date().toISOString(),
      muddown: `:::item{id="${def.id}" name="${def.name}"}\n**${def.name}** — ${def.description}${tagLine}\n:::`,
    });
    return;
  }

  // Check NPCs in the room
  const npc = findNpcInRoom(target, session.currentRoom, world.roomNpcs, world.npcDefs);
  if (npc) {
    send(ws, {
      v: 1,
      id: randomUUID(),
      type: "narrative",
      timestamp: new Date().toISOString(),
      muddown: `:::npc{id="${npc.id}" name="${npc.name}"}\n**${npc.name}** — ${npc.description}\n:::`,
    });
    return;
  }

  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "narrative",
    timestamp: new Date().toISOString(),
    muddown: `You take a closer look at **${target}**... but find nothing remarkable.`,
  });
}

// ─── NPC & Dialogue ──────────────────────────────────────────────────────────

/** Extract the room title from the first `# Heading` in the muddown source. */
function getRoomName(roomId: string): string {
  const room = world.rooms.get(roomId);
  if (!room) return roomId;
  const match = room.muddown.match(/^# (.+)$/m);
  return match ? match[1] : roomId;
}

async function handleTalk(ws: WebSocket, session: PlayerSession, arg: string): Promise<void> {
  if (!arg) {
    send(ws, systemMessage("Talk to whom? Usage: `talk <npc>`"));
    return;
  }

  // Parse: "talk <npc>" or "talk <npc-id> <node-id>" (from cmd: links)
  const parts = arg.split(/\s+/);

  // First try: exact NPC ID match on first token (for cmd: links like "talk guard-7 friendly")
  let npc: NpcDefinition | undefined = undefined;
  let nodeId = "start";

  const directNpc = world.npcDefs.get(parts[0]);
  if (directNpc && directNpc.location === session.currentRoom) {
    npc = directNpc;
    nodeId = parts.length > 1 ? parts.slice(1).join(" ") : "start";
  }

  // Fallback: name-based search using the full arg
  if (!npc) {
    npc = findNpcInRoom(arg, session.currentRoom, world.roomNpcs, world.npcDefs);
    nodeId = "start";
  }

  if (!npc) {
    send(ws, systemMessage(`There's no one called **${arg}** here to talk to.`));
    return;
  }

  // Explicit "end" sentinel — conversation is over
  if (nodeId === "end") {
    session.npcConversations.delete(npc.id);
    send(ws, {
      v: 1,
      id: randomUUID(),
      type: "dialogue",
      timestamp: new Date().toISOString(),
      muddown: `:::dialogue{npc="${npc.id}" mood="neutral"}\n**${npc.name}** nods and turns away.\n:::`,
    });
    return;
  }

  // ── LLM freeform path ────────────────────────────────────────────────────
  if (isLlmConfigured(llmConfig) && npc.backstory) {
    const playerMessage = nodeId === "start" ? null : nodeId;
    const history = session.npcConversations.get(npc.id) ?? [];
    const itemNames = session.inventory
      .map((id) => world.itemDefs.get(id)?.name ?? id)
      .filter(Boolean);

    // Fill the perceptible LLM generation gap with an immediate echo of
    // the player's message and a short non-verbal NPC acknowledgement.
    // The pure helper handles the three cases (start greeting, normal
    // utterance, whitespace-only utterance) so they stay unit-testable.
    for (const muddown of buildTalkFillerMessages(npc.id, npc.name, playerMessage)) {
      send(ws, {
        v: 1,
        id: randomUUID(),
        type: "dialogue",
        timestamp: new Date().toISOString(),
        muddown,
      });
    }

    const result = await generateNpcDialogue(llmConfig, npc, {
      playerName: session.name,
      playerClass: session.characterClass,
      currentRoom: session.currentRoom,
      roomName: getRoomName(session.currentRoom),
      inventory: itemNames,
    }, history, playerMessage);

    if (result) {
      // Update conversation history
      if (playerMessage) {
        history.push({ role: "user", content: playerMessage });
      }
      history.push({ role: "assistant", content: result.speech });
      // Cap stored history to prevent unbounded memory growth
      if (history.length > MAX_HISTORY_MESSAGES) {
        history.splice(0, history.length - MAX_HISTORY_MESSAGES);
      }
      session.npcConversations.set(npc.id, history);

      // Build :::dialogue block from LLM response
      sendLlmDialogue(ws, npc, result);

      if (result.endConversation) {
        session.npcConversations.delete(npc.id);
      }
      return;
    }
    // LLM failed — clear stale history and inform player. The player may
    // already have seen an echo + acknowledgement pose for this turn, so
    // the message needs to be coherent with "the NPC was about to speak"
    // rather than "the NPC isn't paying attention".
    console.warn(
      `handleTalk: LLM returned null for NPC "${npc.id}" ` +
      `(player="${session.name}", room="${session.currentRoom}") — clearing conversation history`,
    );
    session.npcConversations.delete(npc.id);
    send(
      ws,
      systemMessage(
        `**${npc.name}** opens their mouth to reply, then seems to lose the thread of their thought.`,
      ),
    );
    return;
  }

  // ── Static dialogue tree path ────────────────────────────────────────────
  const node = npc.dialogue[nodeId];
  if (!node) {
    console.warn(`Unknown dialogue node "${nodeId}" for NPC "${npc.id}"`);
    send(ws, {
      v: 1,
      id: randomUUID(),
      type: "dialogue",
      timestamp: new Date().toISOString(),
      muddown: `:::dialogue{npc="${npc.id}" mood="neutral"}\n**${npc.name}** has nothing more to say.\n:::`,
    });
    return;
  }

  sendDialogueNode(ws, npc, nodeId, node);
}

function sendDialogueNode(ws: WebSocket, npc: NpcDefinition, nodeId: string, node: DialogueNode): void {
  const mood = node.mood ?? "neutral";
  const lines: string[] = [];
  lines.push(`:::dialogue{npc="${npc.id}" mood="${mood}"}`);
  lines.push(`> **${npc.name}** says, "${escapeDialogueText(node.text)}"`);
  if (node.narrative) {
    lines.push("");
    lines.push(node.narrative);
  }
  if (node.responses.length > 0) {
    lines.push("");
    lines.push("## Responses");
    for (const resp of node.responses) {
      const label = escapeMarkdownLinkLabel(resp.text);
      if (resp.next === null) {
        const dest = linkDest(`cmd:talk ${npc.id} end`);
        lines.push(`- ["${label}"](${dest})`);
      } else {
        const dest = linkDest(`cmd:talk ${npc.id} ${resp.next}`);
        lines.push(`- ["${label}"](${dest})`);
      }
    }
  }
  lines.push(":::");

  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "dialogue",
    timestamp: new Date().toISOString(),
    muddown: lines.join("\n"),
  });
}

/** Strip characters that could break attribute parsing or close container blocks. */
function sanitizeLlmField(text: string): string {
  return text.replace(/\r?\n/g, " ").replace(/:{3,}/g, "").trim();
}

function sendLlmDialogue(ws: WebSocket, npc: NpcDefinition, result: GeneratedDialogue): void {
  const safeMood = sanitizeLlmField(result.mood).replace(/["\}]/g, "") || "neutral";
  const safeSpeech = sanitizeUntrustedText(result.speech);
  const safeNarrative = result.narrative ? sanitizeUntrustedText(result.narrative) : "";
  const lines: string[] = [];
  lines.push(`:::dialogue{npc="${npc.id}" mood="${safeMood}"}`);
  lines.push(`> **${npc.name}** says, "${escapeDialogueText(safeSpeech)}"`);
  if (safeNarrative) {
    lines.push("");
    lines.push(safeNarrative);
  }
  if (result.responses.length > 0 && !result.endConversation) {
    lines.push("");
    lines.push("## Responses");
    for (const resp of result.responses) {
      const label = escapeMarkdownLinkLabel(resp);
      const dest = linkDest(`cmd:talk ${npc.id} ${resp}`);
      lines.push(`- ["${label}"](${dest})`);
    }
  }
  lines.push(":::");

  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "dialogue",
    timestamp: new Date().toISOString(),
    muddown: lines.join("\n"),
  });
}

// ─── Combat ──────────────────────────────────────────────────────────────────

function handleAttack(ws: WebSocket, session: PlayerSession, arg: string): void {
  if (!arg && !session.combat) {
    send(ws, systemMessage("Attack whom? Usage: `attack <npc>`"));
    return;
  }

  let npc: NpcDefinition | undefined;

  if (session.combat) {
    // Continue existing combat (arg is optional — defaults to current opponent)
    npc = world.npcDefs.get(session.combat.npcId);
    if (!npc || !npc.combat) {
      console.error(`Combat NPC "${session.combat.npcId}" not found or has no combat stats`);
      session.combat = null;
      send(ws, systemMessage("Your opponent can no longer fight."));
      return;
    }
  } else {
    // Start new combat
    npc = findNpcInRoom(arg, session.currentRoom, world.roomNpcs, world.npcDefs);
    if (!npc) {
      send(ws, systemMessage(`There's no one called **${arg}** here to attack.`));
      return;
    }
    if (!npc.combat) {
      send(ws, systemMessage(`**${npc.name}** is not hostile and can't be attacked.`));
      return;
    }
    // Initialize combat state
    const hpKey = getNpcHpKey(session.currentRoom, npc.id);
    if (!npcHpMap.has(hpKey)) {
      npcHpMap.set(hpKey, npc.combat.hp);
    }
    session.combat = {
      npcId: npc.id,
      roomId: session.currentRoom,
      round: 0,
      npcMaxHp: npc.combat.maxHp,
    };
  }

  const combat = session.combat;
  const npcStats = npc.combat;
  if (!npcStats) {
    console.error(`Combat NPC "${npc.id}" lost combat stats mid-fight`);
    session.combat = null;
    send(ws, systemMessage("Your opponent can no longer fight."));
    return;
  }
  combat.round++;

  // Calculate player stats (class base + equipment bonuses)
  const playerAtk = getPlayerAttackBonus(session.baseAttackBonus, session.equipped.weapon, world.itemDefs);
  const playerDmg = getPlayerDamage(session.baseDamage, session.equipped.weapon, world.itemDefs);
  const playerAc = getPlayerAc(session.baseAc, session.equipped.armor, session.equipped.accessory, world.itemDefs);

  // Get shared NPC HP
  const hpKey = getNpcHpKey(combat.roomId, combat.npcId);
  let npcHp = npcHpMap.get(hpKey);
  if (npcHp == null || npcHp <= 0) {
    // Another player defeated this NPC
    session.combat = null;
    send(ws, systemMessage(`**${npc.name}** has already been defeated.`));
    return;
  }

  const initiative = `player:${session.name},npc:${npc.id}`;
  const lines: string[] = [];
  lines.push(`:::combat{round=${combat.round} initiative="${initiative}"}`);
  lines.push(`## Round ${combat.round}`);
  lines.push("");

  // Player attacks NPC
  const playerResult = resolveAttack(playerAtk, playerDmg, npcStats.ac);
  if (playerResult.hit) {
    npcHp = Math.max(0, npcHp - playerResult.damage);
    npcHpMap.set(hpKey, npcHp);
  }
  lines.push(formatAttackLine(
    `@${session.name}`, npc.name,
    session.equipped.weapon ? world.itemDefs.get(session.equipped.weapon)?.name : undefined,
    playerResult, npcHp, combat.npcMaxHp,
  ));

  // Check if NPC is defeated
  if (npcHp <= 0) {
    lines.push("");
    lines.push(`**${npc.name}** collapses!`);
    lines.push(":::");

    send(ws, {
      v: 1, id: randomUUID(), type: "combat",
      timestamp: new Date().toISOString(), muddown: lines.join("\n"),
    });

    // Victory message
    send(ws, systemMessage(`You defeated the **${npc.name}**! (+${npcStats.xp} XP)`));

    // Award XP (persisted for authenticated characters via saveCharacterSession)
    session.xp += npcStats.xp;

    // Remove NPC from room and clean up shared HP
    npcHpMap.delete(hpKey);
    db.removeNpcHp(combat.roomId, npc.id);
    const roomNpcList = world.roomNpcs.get(combat.roomId);
    if (roomNpcList) {
      const idx = roomNpcList.indexOf(npc.id);
      if (idx !== -1) roomNpcList.splice(idx, 1);
    }

    // Record defeated NPC for respawn
    const now = new Date();
    db.addDefeatedNpc({
      npcId: npc.id,
      roomId: combat.roomId,
      defeatedAt: now.toISOString(),
      respawnAt: new Date(now.getTime() + NPC_RESPAWN_MS).toISOString(),
    });

    // Notify other players in combat with this NPC that it's dead
    for (const [otherWs, otherSession] of sessions) {
      if (otherWs !== ws && otherSession.combat?.npcId === npc.id && otherSession.combat?.roomId === combat.roomId) {
        otherSession.combat = null;
        send(otherWs, systemMessage(`**${npc.name}** was defeated by ${session.name}!`));
      }
    }

    broadcastToRoom(session.currentRoom, session, `*${session.name} defeated the ${npc.name}!*`);
    session.combat = null;
    return;
  }

  // NPC retaliates
  lines.push("");
  const npcResult = resolveAttack(npcStats.attackBonus, npcStats.damage, playerAc);
  if (npcResult.hit) {
    session.hp = Math.max(0, session.hp - npcResult.damage);
  }
  lines.push(formatAttackLine(
    npc.name, `@${session.name}`, undefined,
    npcResult, session.hp, session.maxHp,
  ));

  // Check if player is defeated
  if (session.hp <= 0) {
    lines.push("");
    lines.push(`**@${session.name}** falls unconscious!`);
    lines.push(":::");

    send(ws, {
      v: 1, id: randomUUID(), type: "combat",
      timestamp: new Date().toISOString(), muddown: lines.join("\n"),
    });

    handlePlayerDefeat(ws, session);
    return;
  }

  // Combat continues — add action links
  lines.push("");
  lines.push(`@${session.name} HP: ${session.hp}/${session.maxHp}`);
  lines.push("");
  lines.push("## Actions");
  lines.push(`- [Attack](${linkDest(`cmd:attack ${npc.id}`)})`);
  lines.push(`- [Flee](cmd:flee)`);
  lines.push(":::");

  send(ws, {
    v: 1, id: randomUUID(), type: "combat",
    timestamp: new Date().toISOString(), muddown: lines.join("\n"),
  });
}

function handleFlee(ws: WebSocket, session: PlayerSession): void {
  if (!session.combat) {
    send(ws, systemMessage("You're not in combat."));
    return;
  }

  const npc = world.npcDefs.get(session.combat.npcId);
  const npcStats = npc?.combat;

  // NPC gets a free attack as you flee
  if (npc && npcStats) {
    const playerAc = getPlayerAc(session.baseAc, session.equipped.armor, session.equipped.accessory, world.itemDefs);
    const result = resolveAttack(npcStats.attackBonus, npcStats.damage, playerAc);
    if (result.hit) {
      session.hp = Math.max(0, session.hp - result.damage);
    }

    const lines: string[] = [];
    lines.push(`:::combat{round=${session.combat.round} initiative="npc:${npc.id}"}`);
    lines.push(`**@${session.name}** attempts to flee!`);
    lines.push("");
    lines.push(formatAttackLine(npc.name, `@${session.name}`, undefined, result, session.hp, session.maxHp));
    lines.push(":::");

    send(ws, {
      v: 1, id: randomUUID(), type: "combat",
      timestamp: new Date().toISOString(), muddown: lines.join("\n"),
    });

    if (session.hp <= 0) {
      handlePlayerDefeat(ws, session);
      return;
    }
  } else {
    console.error(`Flee: NPC "${session.combat.npcId}" not found or has no combat stats — skipping retaliation`);
  }

  session.combat = null;

  // Move to a random valid exit
  const exits = world.connections.get(session.currentRoom);
  if (exits) {
    const validDirections = Object.keys(exits).filter(
      (dir) => exits[dir] && world.rooms.has(exits[dir]),
    );
    if (validDirections.length > 0) {
      const dir = validDirections[Math.floor(random() * validDirections.length)];
      const targetRoom = exits[dir];
      broadcastToRoom(session.currentRoom, session, `*${session.name} flees ${dir}!*`);
      session.currentRoom = targetRoom;
      session.npcConversations.clear();
      broadcastToRoom(session.currentRoom, session, `*${session.name} arrives in a panic.*`);
      send(ws, systemMessage("You flee from combat!"));
      sendRoom(ws, session.currentRoom, session).catch((err) => {
        console.error(`sendRoom failed [room=${session.currentRoom}]:`, err instanceof Error ? err.message : err);
        send(ws, systemMessage("Failed to load the room. Try `look` to retry."));
      });
      return;
    }
  }
  // Fallback: stay in room — no exits to flee through
  send(ws, systemMessage("You scramble to escape but find no way out!"));
  sendRoom(ws, session.currentRoom, session).catch((err) => {
    console.error(`sendRoom failed [room=${session.currentRoom}]:`, err instanceof Error ? err.message : err);
    send(ws, systemMessage("Failed to load the room. Try `look` to retry."));
  });
}

function handlePlayerDefeat(ws: WebSocket, session: PlayerSession): void {
  if (!world.rooms.has(RESPAWN_ROOM)) {
    console.error(`Respawn room "${RESPAWN_ROOM}" not found in world — cannot teleport player`);
    send(ws, systemMessage("Something went wrong. Please reconnect."));
    return;
  }

  resetPlayerAfterDefeat(session, RESPAWN_ROOM);

  send(ws, systemMessage(
    "You were knocked unconscious... You awaken back in **Town Square**, fully healed.",
  ));
  broadcastToRoom(RESPAWN_ROOM, session, `*${session.name} stumbles in, looking dazed.*`);
  sendRoom(ws, session.currentRoom, session).catch((err) => {
    console.error(`sendRoom failed [room=${session.currentRoom}]:`, err instanceof Error ? err.message : err);
    send(ws, systemMessage("Failed to load the room. Try `look` to retry."));
  });
  sendInventoryState(ws, session);
}

// ─── Item Commands ───────────────────────────────────────────────────────────

function handleGet(ws: WebSocket, session: PlayerSession, arg: string): void {
  if (!arg) {
    send(ws, systemMessage("Get what? Usage: `get <item>`"));
    return;
  }

  const roomItemIds = world.roomItems.get(session.currentRoom) ?? [];
  const def = findItemByName(arg, roomItemIds, world.itemDefs);
  if (!def) {
    send(ws, systemMessage(`You don't see **${arg}** here.`));
    return;
  }

  if (def.fixed) {
    send(ws, systemMessage(`The **${def.name}** can't be picked up.`));
    return;
  }

  // Remove from room, add to inventory
  const idx = roomItemIds.indexOf(def.id);
  if (idx !== -1) roomItemIds.splice(idx, 1);
  world.roomItems.set(session.currentRoom, roomItemIds);
  session.inventory.push(def.id);

  send(ws, systemMessage(`You pick up the **${def.name}**.`));
  sendInventoryState(ws, session);
  broadcastToRoom(session.currentRoom, session, `*${session.name} picks up a ${def.name}.*`);
}

function handleDrop(ws: WebSocket, session: PlayerSession, arg: string): void {
  if (!arg) {
    send(ws, systemMessage("Drop what? Usage: `drop <item>`"));
    return;
  }

  const def = findItemByName(arg, session.inventory, world.itemDefs);
  if (!def) {
    send(ws, systemMessage(`You don't have **${arg}**.`));
    return;
  }

  // Check not equipped
  for (const [slot, eqId] of Object.entries(session.equipped)) {
    if (eqId === def.id) {
      send(ws, systemMessage(`You need to \`unequip ${slot}\` first.`));
      return;
    }
  }

  // Remove from inventory, add to room
  const idx = session.inventory.indexOf(def.id);
  if (idx !== -1) session.inventory.splice(idx, 1);
  const roomItemIds = world.roomItems.get(session.currentRoom) ?? [];
  roomItemIds.push(def.id);
  world.roomItems.set(session.currentRoom, roomItemIds);

  send(ws, systemMessage(`You drop the **${def.name}**.`));
  sendInventoryState(ws, session);
  broadcastToRoom(session.currentRoom, session, `*${session.name} drops a ${def.name}.*`);
}

function sendInventory(ws: WebSocket, session: PlayerSession): void {
  const items: string[] = [];
  for (const id of session.inventory) {
    const def = world.itemDefs.get(id);
    if (!def) {
      console.warn(`Unknown item ID "${id}" in inventory [player=${session.id}]`);
      continue;
    }
    items.push(`- [${def.name}](item:${def.id})`);
  }

  const equippedLines: string[] = [];
  for (const [slot, id] of Object.entries(session.equipped)) {
    const def = id ? world.itemDefs.get(id) : null;
    equippedLines.push(`- **${slot}**: ${def ? `[${def.name}](item:${def.id})` : "*empty*"}`);
  }

  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: `:::system{type="inventory"}
# Inventory

${items.length > 0 ? items.join("\n") : "*Your inventory is empty.*"}

## Equipment

${equippedLines.join("\n")}
:::`,
  });
}

function sendInventoryState(ws: WebSocket, session: PlayerSession, ready = false): void {
  const state = buildInventoryState(session.inventory, session.equipped, world.itemDefs);
  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: "",
    meta: ready ? { inventoryState: state, ready: true } : { inventoryState: state },
  });
}

function handleEquip(ws: WebSocket, session: PlayerSession, arg: string): void {
  if (!arg) {
    send(ws, systemMessage("Equip what? Usage: `equip <item>`"));
    return;
  }

  const def = findItemByName(arg, session.inventory, world.itemDefs);
  if (!def) {
    send(ws, systemMessage(`You don't have **${arg}**.`));
    return;
  }

  if (!def.equippable || !def.slot) {
    send(ws, systemMessage(`The **${def.name}** can't be equipped.`));
    return;
  }

  // Unequip current item in that slot
  const currentId = session.equipped[def.slot];
  if (currentId === def.id) {
    send(ws, systemMessage(`The **${def.name}** is already equipped.`));
    return;
  }
  if (currentId) {
    const currentDef = world.itemDefs.get(currentId);
    send(ws, systemMessage(`You unequip the **${currentDef?.name ?? currentId}** and equip the **${def.name}**.`));
  } else {
    send(ws, systemMessage(`You equip the **${def.name}**.`));
  }

  session.equipped[def.slot] = def.id;
  sendInventoryState(ws, session);
}

function handleUnequip(ws: WebSocket, session: PlayerSession, arg: string): void {
  if (!arg) {
    send(ws, systemMessage("Unequip what? Usage: `unequip <slot>` (weapon, armor, accessory)"));
    return;
  }

  const validSlots: EquipSlot[] = ["weapon", "armor", "accessory"];
  const lowered = arg.toLowerCase();
  const slot = validSlots.find((s) => s === lowered);
  if (!slot) {
    // Try to find by item name
    for (const [s, id] of Object.entries(session.equipped)) {
      if (!id) continue;
      const def = world.itemDefs.get(id);
      if (def && (def.id === lowered || def.name.toLowerCase() === lowered)) {
        session.equipped[s as EquipSlot] = null;
        send(ws, systemMessage(`You unequip the **${def.name}**.`));
        sendInventoryState(ws, session);
        return;
      }
    }
    send(ws, systemMessage(`Invalid slot. Use: \`unequip weapon\`, \`unequip armor\`, or \`unequip accessory\`.`));
    return;
  }

  const currentId = session.equipped[slot];
  if (!currentId) {
    send(ws, systemMessage(`Nothing is equipped in the **${slot}** slot.`));
    return;
  }
  const def = world.itemDefs.get(currentId);
  session.equipped[slot] = null;
  send(ws, systemMessage(`You unequip the **${def?.name ?? currentId}**.`));
  sendInventoryState(ws, session);
}

function handleUse(ws: WebSocket, session: PlayerSession, arg: string): void {
  if (!arg) {
    send(ws, systemMessage("Use what? Usage: `use <item>`"));
    return;
  }

  // Check inventory first, then room (for fixed usable items)
  const allItems = [...session.inventory, ...(world.roomItems.get(session.currentRoom) ?? [])];
  const def = findItemByName(arg, allItems, world.itemDefs);
  if (!def) {
    send(ws, systemMessage(`You don't see **${arg}** here and don't have it.`));
    return;
  }

  if (!def.usable) {
    send(ws, systemMessage(`You can't figure out how to use the **${def.name}**.`));
    return;
  }

  const effect = def.useEffect ?? "use";
  const messages: Record<string, string> = {
    eat: `You eat the **${def.name}**. Refreshing!`,
    light: `You light the **${def.name}**. It casts a warm glow.`,
    read: `You read the **${def.name}**. The words swim before your eyes...`,
    bless: `You use the **${def.name}**. A sense of peace washes over you.`,
    "look-through": `You look through the **${def.name}**. The view is breathtaking!`,
    fish: `You cast with the **${def.name}**. The line bobs gently in the water.`,
    use: `You use the **${def.name}**.`,
  };

  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "narrative",
    timestamp: new Date().toISOString(),
    muddown: messages[effect] ?? messages["use"],
  });

  // Consumable items are removed after use
  const consumable = ["eat", "bless", "light"];
  if (consumable.includes(effect)) {
    const invIdx = session.inventory.indexOf(def.id);
    if (invIdx !== -1) {
      session.inventory.splice(invIdx, 1);
      send(ws, systemMessage(`The **${def.name}** is consumed.`));
      sendInventoryState(ws, session);
    } else {
      const roomItems = world.roomItems.get(session.currentRoom);
      if (roomItems) {
        const roomIdx = roomItems.indexOf(def.id);
        if (roomIdx !== -1) {
          roomItems.splice(roomIdx, 1);
          send(ws, systemMessage(`The **${def.name}** is consumed.`));
        } else {
          console.error(`Consumable item ${def.id} not found in inventory or room ${session.currentRoom}`);
        }
      } else {
        console.error(`Consumable item ${def.id} not found in inventory or room ${session.currentRoom}`);
      }
    }
  }
}

function handleCombine(ws: WebSocket, session: PlayerSession, arg: string): void {
  // Expected format: "item1 with item2"
  const parts = arg.split(/\s+with\s+/i);
  if (parts.length !== 2) {
    send(ws, systemMessage("Usage: `combine <item> with <item>`"));
    return;
  }

  const [name1, name2] = parts.map((p) => p.trim());
  const allItems = [...session.inventory, ...(world.roomItems.get(session.currentRoom) ?? [])];
  const def1 = findItemByName(name1, allItems, world.itemDefs);
  const def2 = findItemByName(name2, allItems, world.itemDefs);

  if (!def1) {
    send(ws, systemMessage(`You don't see **${name1}** here and don't have it.`));
    return;
  }
  if (!def2) {
    send(ws, systemMessage(`You don't see **${name2}** here and don't have it.`));
    return;
  }

  // Find matching recipe
  const recipe = world.recipes.find(
    (r) =>
      (r.item1 === def1.id && r.item2 === def2.id) ||
      (r.item1 === def2.id && r.item2 === def1.id)
  );

  if (!recipe) {
    send(ws, systemMessage(`You can't figure out how to combine the **${def1.name}** with the **${def2.name}**.`));
    return;
  }

  const resultDef = world.itemDefs.get(recipe.result);
  if (!resultDef) {
    console.error(`Combine recipe result "${recipe.result}" not found in itemDefs (recipe: ${recipe.item1} + ${recipe.item2})`);
    send(ws, systemMessage("Something went wrong with that combination."));
    return;
  }

  // Pre-check: locate both ingredients before mutating any state
  const removalPlan: Array<{ id: string; source: "inventory"; index: number } | { id: string; source: "room"; array: string[]; index: number }> = [];
  const claimedInvIndices = new Set<number>();
  const claimedRoomIndices = new Set<number>();
  for (const ingredient of [def1.id, def2.id]) {
    const invIdx = findUnclaimedIndex(session.inventory, ingredient, claimedInvIndices);
    if (invIdx !== -1) {
      claimedInvIndices.add(invIdx);
      removalPlan.push({ id: ingredient, source: "inventory", index: invIdx });
    } else {
      const roomItems = world.roomItems.get(session.currentRoom);
      const roomIdx = roomItems ? findUnclaimedIndex(roomItems, ingredient, claimedRoomIndices) : -1;
      if (roomItems && roomIdx !== -1) {
        claimedRoomIndices.add(roomIdx);
        removalPlan.push({ id: ingredient, source: "room", array: roomItems, index: roomIdx });
      } else {
        console.error(`Combine ingredient "${ingredient}" not found in inventory or room ${session.currentRoom} [player=${session.id}]`);
        send(ws, systemMessage("Something went wrong removing an ingredient."));
        return;
      }
    }
  }

  // Both ingredients verified — remove in reverse index order to keep indices stable
  for (const entry of [...removalPlan].sort((a, b) => b.index - a.index)) {
    if (entry.source === "inventory") {
      session.inventory.splice(entry.index, 1);
    } else {
      entry.array.splice(entry.index, 1);
    }
  }

  // Add result to inventory
  session.inventory.push(resultDef.id);

  send(ws, {
    v: 1,
    id: randomUUID(),
    type: "narrative",
    timestamp: new Date().toISOString(),
    muddown: `${recipe.description}\n\nYou now have: **${resultDef.name}**`,
  });
  sendInventoryState(ws, session);
}

function broadcast(sender: PlayerSession, message: string): void {
  const muddown = `**${sender.name}** says: "${sanitizeUntrustedText(message)}"`;
  for (const [ws, s] of sessions) {
    if (s.currentRoom === sender.currentRoom) {
      send(ws, {
        v: 1,
        id: randomUUID(),
        type: "narrative",
        timestamp: new Date().toISOString(),
        muddown,
      });
    }
  }
}

function broadcastToRoom(roomId: string, exclude: PlayerSession, message: string): void {
  for (const [ws, s] of sessions) {
    if (s.currentRoom === roomId && s.id !== exclude.id) {
      send(ws, {
        v: 1,
        id: randomUUID(),
        type: "narrative",
        timestamp: new Date().toISOString(),
        muddown: message,
      });
    }
  }
}

/**
 * Send a world-scope system announcement to every connected session.
 *
 * Emits a `:::system{type=<systemType> scope="world"}` block per
 * SPECIFICATION.md §3.6 so external transports (Discord feed channel, IRC
 * bridge) can route the message to a shared channel; in-game clients render
 * it the same as any other system block.
 *
 * Use only for content that is safe to share publicly: server lifecycle
 * (boot, scheduled reboot, shutdown), public events, world-state
 * announcements. Per-player state MUST NOT use this path.
 *
 * Returns a Promise that resolves once every per-socket `ws.send()` callback
 * has settled (success or error). Callers that need delivery confirmation
 * before tearing the socket down — most importantly the shutdown handler,
 * which races this against a `setTimeout` cap so a wedged socket cannot
 * stall process exit — should `await` this; fire-and-forget callers can
 * ignore the return value without functional change.
 */
function broadcastWorld(
  text: string,
  systemType: "notification" | "shutdown" | "boot" | "event" = "notification",
): Promise<void> {
  const envelope: ServerMessage = {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: buildWorldBroadcastBlock(text, systemType),
  };
  const payload = JSON.stringify(envelope);
  const pending: Promise<void>[] = [];
  const sendTo = (ws: WebSocket, label: string): void => {
    if (ws.readyState !== WebSocket.OPEN) return;
    pending.push(
      new Promise<void>((resolve) => {
        ws.send(payload, (err) => {
          if (err) console.warn(`broadcastWorld: ${label} send error:`, err.message);
          resolve();
        });
      }),
    );
  };
  // Gameplay sessions and feed subscribers receive the same payload. This is
  // the ONLY code path that writes to feed subscribers, which guarantees by
  // construction that `scope="player"` traffic can never reach them.
  for (const ws of sessions.keys()) sendTo(ws, "session");
  for (const ws of feedSubscribers) sendTo(ws, "feed");
  return Promise.all(pending).then(() => undefined);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState !== WebSocket.OPEN) {
    console.debug(`send: socket not open (readyState=${ws.readyState}), dropping type=${msg.type}`);
    return;
  }
  ws.send(JSON.stringify(msg), (err) => {
    if (err) console.warn(`send: WebSocket send error:`, err.message);
  });
}

function systemMessage(text: string): ServerMessage {
  return {
    v: 1,
    id: randomUUID(),
    type: "system",
    timestamp: new Date().toISOString(),
    muddown: `:::system{type="notification"}\n${text}\n:::`,
  };
}

// ─── Persistence Helpers ─────────────────────────────────────────────────────

function saveCharacterSession(session: PlayerSession): boolean {
  if (!session.characterId) return false;
  try {
    db.saveCharacterState(session.characterId, {
      currentRoom: session.currentRoom,
      inventory: session.inventory,
      equipped: session.equipped,
      hp: session.hp,
      maxHp: session.maxHp,
      xp: session.xp,
    });
    return true;
  } catch (err) {
    console.error(
      `Failed to save character state [character=${session.characterId}] [name=${session.name}] [room=${session.currentRoom}] [inventory=${JSON.stringify(session.inventory)}]:`,
      err,
    );
    return false;
  }
}

function saveAllState(): void {
  // Save all authenticated character sessions
  for (const [, session] of sessions) {
    saveCharacterSession(session);
  }
  // Save world state (independent try/catch so one failure doesn't block the other)
  try {
    db.saveAllRoomItems(world.roomItems);
  } catch (err) {
    console.error("Failed to save room items:", err);
  }
  try {
    db.saveAllNpcHp(npcHpMap);
  } catch (err) {
    console.error("Failed to save NPC HP:", err);
  }
}

// Auto-save timer
const saveTimer = setInterval(saveAllState, SAVE_INTERVAL_MS);

// ─── Compliance Check Scheduler ──────────────────────────────────────────────

const COMPLIANCE_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const COMPLIANCE_INITIAL_DELAY_MS = 60 * 1000; // 1 minute after startup

let activeComplianceRun: Promise<void> | null = null;

function scheduleCompliance(label: string): void {
  if (activeComplianceRun) return; // previous run still in progress
  const startedAt = new Date().toISOString();
  const run = runComplianceChecks(db)
    .catch(err => console.error(`[${startedAt}] Compliance check (${label}) failed:`, err))
    .finally(() => { if (activeComplianceRun === run) activeComplianceRun = null; });
  activeComplianceRun = run;
}

const complianceInitialTimer = setTimeout(() => scheduleCompliance("startup run"), COMPLIANCE_INITIAL_DELAY_MS);
complianceInitialTimer.unref();

const complianceTimer = setInterval(() => scheduleCompliance("scheduled run"), COMPLIANCE_INTERVAL_MS);
complianceTimer.unref();

// ─── Graceful Shutdown ───────────────────────────────────────────────────────

async function shutdown(): Promise<void> {
  console.log("Shutting down — saving all state...");

  // Notify connected sessions before tearing down the WebSocket layer so the
  // send is enqueued before the socket close-loop runs. (TCP delivery is not
  // guaranteed once we exit; we just make sure the close frame doesn't beat
  // our payload into the kernel send buffer.) World-scope so external feeds
  // (Discord channel) see it too. Awaited with a 1-second cap so a wedged
  // socket can't stall the rest of the shutdown path.
  try {
    const broadcast = broadcastWorld(
      "**Server**: shutting down. Reconnect in a moment.",
      "shutdown",
    );
    const cap = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 1_000);
      t.unref();
    });
    await Promise.race([broadcast, cap]);
  } catch (err) {
    console.warn("Error broadcasting shutdown notice:", err);
  }

  clearInterval(respawnTimer);
  clearInterval(saveTimer);
  clearTimeout(complianceInitialTimer);
  clearInterval(complianceTimer);

  // Force exit if shutdown hangs (e.g., lingering connections or stuck compliance run)
  const forceExitTimer = setTimeout(() => {
    console.warn("Forced shutdown after timeout.");
    process.exit(1);
  }, 15_000);
  forceExitTimer.unref();

  if (activeComplianceRun) {
    console.log("Waiting for in-progress compliance check to finish...");
    await activeComplianceRun;
  }

  saveAllState();
  db.cleanExpiredSessions();

  // Close all WebSocket connections first
  for (const ws of wss.clients) {
    try {
      ws.close(1001, "Server shutting down");
    } catch (err) {
      console.warn("Error closing WebSocket during shutdown:", err);
    }
  }
  for (const ws of feedWss.clients) {
    try {
      ws.close(1001, "Server shutting down");
    } catch (err) {
      console.warn("Error closing feed WebSocket during shutdown:", err);
    }
  }

  const closeAsync = (
    fn: (cb: (err?: Error | null) => void) => unknown,
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      fn((err) => (err ? reject(err) : resolve()));
    });

  await closeAsync((cb) => wss.close(cb));
  console.log("WebSocket server closed.");
  await closeAsync((cb) => feedWss.close(cb));
  console.log("Feed WebSocket server closed.");
  await closeAsync((cb) => server.close(cb));
  console.log("HTTP server closed.");
  db.close();
  clearTimeout(forceExitTimer);
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});
