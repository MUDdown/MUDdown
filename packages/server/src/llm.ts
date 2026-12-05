import { generateText, Output } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { z } from "zod";
import type { NpcDefinition } from "@muddown/shared";

// ─── Configuration ───────────────────────────────────────────────────────────

export type LlmProvider = "anthropic" | "none";

export interface LlmConfig {
  provider: LlmProvider;
  model: string;
}

/** Read LLM configuration from environment variables. */
export function getLlmConfig(): LlmConfig {
  const raw = process.env.LLM_PROVIDER ?? "";
  // Auto-detect: if ANTHROPIC_API_KEY is set but LLM_PROVIDER isn't, infer anthropic
  const provider: LlmProvider =
    raw === "anthropic" || (!raw && process.env.ANTHROPIC_API_KEY) ? "anthropic" : "none";
  if (provider === "anthropic") {
    if (!process.env.ANTHROPIC_API_KEY) {
      console.warn("LLM_PROVIDER=anthropic but ANTHROPIC_API_KEY is not set — falling back to static dialogue");
      return { provider: "none", model: "" };
    }
    const model = process.env.LLM_MODEL ?? "claude-haiku-4-5-20251001";
    return { provider, model };
  }
  return { provider: "none", model: "" };
}

/** Returns true if an LLM provider is configured and ready. */
export function isLlmConfigured(config: LlmConfig): boolean {
  return config.provider !== "none";
}

// ─── Conversation Types ──────────────────────────────────────────────────────

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface PlayerContext {
  playerName: string;
  playerClass: string | null;
  currentRoom: string;
  roomName: string;
  inventory: string[];
}

export interface GeneratedDialogue {
  speech: string;
  mood: string;
  narrative: string;
  responses: string[];
  endConversation: boolean;
}

// ─── Schema ──────────────────────────────────────────────────────────────────

const dialogueSchema = z.object({
  speech: z.string().describe("What the NPC says, in character. 1-3 sentences."),
  mood: z.string().describe("Emotional tone of the NPC's speech (e.g., friendly, worried, conspiratorial, angry, amused)"),
  narrative: z.string().describe("A brief third-person action description of what the NPC does while speaking (e.g., 'He leans in and lowers his voice.')"),
  responses: z.array(z.string()).describe("2-4 suggested short player responses (3-10 words each). The last one should always be a way to end the conversation."),
  endConversation: z.boolean().describe("True if this is a natural farewell/ending to the conversation"),
});

// ─── System Prompt ───────────────────────────────────────────────────────────

function buildSystemPrompt(npc: NpcDefinition, ctx: PlayerContext): string {
  const lines: string[] = [
    `You are ${npc.name}, an NPC in a text-based fantasy MUD called Northkeep.`,
    "",
    "## Your Character",
    npc.backstory || npc.description,
    "",
    "## Rules",
    `- Stay in character as ${npc.name} at all times.`,
    "- Speak naturally in 1-3 sentences. Do not monologue.",
    "- The speech field is ONLY spoken words — no actions, gestures, or stage directions like *rings bell* or *leans in*. Those belong in the narrative field.",
    "- Your knowledge is limited to what your character would know. Do not reveal game mechanics, other rooms you haven't visited, or meta-game information.",
    "- If the player asks about something you don't know about, say so in character.",
    "- Do not repeat yourself across turns. Vary your phrasing.",
    "- The narrative field is a brief third-person action description (what you physically do while speaking). It must not repeat or paraphrase your speech.",
    "- Always include 2-4 response suggestions. The last response should be a polite way to end the conversation.",
    "- Set endConversation to true only if you are saying goodbye or the conversation has reached a natural end.",
    "",
    "## Current Context",
    `- You are in: ${ctx.roomName}`,
    `- Speaking to: ${ctx.playerName}${ctx.playerClass ? ` (a ${ctx.playerClass})` : ""}`,
  ];

  if (ctx.inventory.length > 0) {
    lines.push(`- The player is carrying: ${ctx.inventory.join(", ")}`);
  }

  if (npc.combat) {
    lines.push("- You are a combatant. If provoked or threatened, you may become hostile in your speech.");
  }

  return lines.join("\n");
}

// ─── Generation ──────────────────────────────────────────────────────────────

const LLM_TIMEOUT = 8_000; // 8 seconds max
export const MAX_HISTORY_MESSAGES = 20;

/**
 * Generate an NPC dialogue response using the configured LLM provider.
 * Returns null on any failure (timeout, API error, invalid response) so the
 * caller can fall back to the static dialogue tree.
 */
export async function generateNpcDialogue(
  config: LlmConfig,
  npc: NpcDefinition,
  ctx: PlayerContext,
  history: ConversationMessage[],
  playerMessage: string | null,
): Promise<GeneratedDialogue | null> {
  if (!isLlmConfigured(config)) return null;

  const system = buildSystemPrompt(npc, ctx);

  // Build message history for the LLM
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [];

  const trimmedHistory = history.slice(-MAX_HISTORY_MESSAGES);
  for (const msg of trimmedHistory) {
    messages.push({ role: msg.role, content: msg.content });
  }

  if (playerMessage !== null) {
    messages.push({ role: "user", content: playerMessage });
  } else {
    // Initial greeting — prompt the NPC to introduce themselves
    messages.push({ role: "user", content: `[A ${ctx.playerClass ?? "traveller"} named ${ctx.playerName} approaches and wants to talk to you.]` });
  }

  try {
    const provider = createProvider(config);
    const { output: object } = await generateText({
      model: provider(config.model),
      output: Output.object({ schema: dialogueSchema }),
      instructions: system,
      messages,
      abortSignal: AbortSignal.timeout(LLM_TIMEOUT),
    });

    // Validate minimum response quality
    if (!object.speech || object.responses.length < 2) {
      console.warn(`LLM returned low-quality dialogue for NPC "${npc.id}" — falling back to static`);
      return null;
    }

    return object;
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      console.warn(`LLM timeout for NPC "${npc.id}" after ${LLM_TIMEOUT}ms — falling back to static dialogue`);
    } else {
      console.error(`LLM error for NPC "${npc.id}":`, err instanceof Error ? err.message : err);
    }
    return null;
  }
}

// ─── Provider Factory ────────────────────────────────────────────────────────

function createProvider(config: LlmConfig) {
  switch (config.provider) {
    case "anthropic":
      return createAnthropic();
    default:
      throw new Error(`Unknown LLM provider: ${config.provider}`);
  }
}

// ─── Hint Generation ─────────────────────────────────────────────────────────

export interface HintContext {
  playerName: string;
  playerClass: string | null;
  roomName: string;
  roomDescription: string;
  exits: string[];
  npcs: string[];
  roomItems: string[];
  inventoryItems: string[];
  inCombat: boolean;
  hp: number;
  maxHp: number;
}

export interface GeneratedHint {
  hint: string;
  suggestedCommands: string[];
}

const hintSchema = z.object({
  hint: z.string().describe("A helpful, in-character hint or suggestion for the player. 1-3 sentences. Do not reveal spoilers or exact solutions."),
  suggestedCommands: z.array(z.string()).describe("1-3 specific commands the player could try next (e.g., 'talk crier', 'go north', 'examine fountain')."),
});

function buildHintSystemPrompt(ctx: HintContext): string {
  const lines: string[] = [
    "You are a helpful game assistant for Northkeep, a text-based fantasy MUD.",
    "",
    "## Rules",
    "- Give a brief, encouraging hint based on the player's current situation.",
    "- Do not reveal exact puzzle solutions. Nudge, don't solve.",
    "- Mention specific things the player can interact with (NPCs, items, exits).",
    "- Suggest 1-3 concrete commands they could try.",
    "- **Only suggest commands from the Available Commands list below.** Do not invent commands.",
    "- Keep it under 3 sentences.",
    "- Be warm and helpful, like a friendly narrator.",
    "",
    "## Available Commands",
    "look, go <direction>, examine <target>, talk <npc>, get <item>, drop <item>,",
    "inventory, equip <item>, unequip <slot>, use <item>, combine <item> with <item>,",
    "attack <target>, flee, say <message>, who, help, hint",
    "",
    "Directions: north, south, east, west, up, down, northeast, northwest, southeast, southwest",
    "",
    "## Current Situation",
    `- Player: ${ctx.playerName}${ctx.playerClass ? ` (${ctx.playerClass})` : ""}`,
    `- Location: ${ctx.roomName}`,
    `- HP: ${ctx.hp}/${ctx.maxHp}`,
  ];

  if (ctx.roomDescription) {
    lines.push(`- Room: ${ctx.roomDescription}`);
  }

  if (ctx.inCombat) {
    lines.push("- **Currently in combat!**");
  }

  if (ctx.exits.length > 0) {
    lines.push(`- Exits: ${ctx.exits.join(", ")}`);
  }

  if (ctx.npcs.length > 0) {
    lines.push(`- NPCs here: ${ctx.npcs.join(", ")}`);
  }

  if (ctx.roomItems.length > 0) {
    lines.push(`- Items on ground: ${ctx.roomItems.join(", ")}`);
  }

  if (ctx.inventoryItems.length > 0) {
    lines.push(`- Carrying: ${ctx.inventoryItems.join(", ")}`);
  }

  return lines.join("\n");
}

const HINT_TIMEOUT = 6_000;

/**
 * Generate a context-aware hint using the configured LLM provider.
 * Returns null on any failure so the caller can fall back to static tips.
 */
export async function generateHint(
  config: LlmConfig,
  ctx: HintContext,
): Promise<GeneratedHint | null> {
  if (!isLlmConfigured(config)) return null;

  const system = buildHintSystemPrompt(ctx);

  try {
    const provider = createProvider(config);
    const { output: object } = await generateText({
      model: provider(config.model),
      output: Output.object({ schema: hintSchema }),
      instructions: system,
      messages: [
        { role: "user", content: "What should I do?" },
      ],
      abortSignal: AbortSignal.timeout(HINT_TIMEOUT),
    });

    if (!object.hint) {
      console.warn("Hint generation: LLM returned empty hint field — falling back to static");
      return null;
    }

    return {
      hint: object.hint,
      suggestedCommands: object.suggestedCommands.slice(0, 3),
    };
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      console.warn(`Hint generation timeout after ${HINT_TIMEOUT}ms`);
    } else if (err instanceof Error && err.name === "AI_NoObjectGeneratedError") {
      const cause = (err as Error & { cause?: unknown }).cause;
      console.error(
        "Hint generation: LLM response failed schema validation:",
        err,
        cause instanceof Error ? cause.message : cause,
      );
    } else {
      console.error("Hint generation error:", err);
    }
    return null;
  }
}

// ─── Dynamic Room Descriptions ───────────────────────────────────────────────

export interface RoomDescriptionContext {
  roomId: string;
  roomName: string;
  staticDescription: string;
  lighting: string;
  region: string;
  exits: string[];
  playerName: string;
  playerClass: string | null;
  hp: number;
  maxHp: number;
  inventoryItems: string[];
  equippedItems: string[];
  inCombat: boolean;
}

export interface GeneratedRoomDescription {
  description: string;
}

const roomDescriptionSchema = z.object({
  description: z.string().describe(
    "A brief second-person atmospheric impression. 1-2 sentences. " +
    "Use 'you' perspective. Never use the player's name. " +
    "Add sensory or emotional color based on the player's state."
  ),
});

function buildRoomDescriptionSystemPrompt(ctx: RoomDescriptionContext): string {
  const lines: string[] = [
    "You are the narrator for Northkeep, a text-based fantasy MUD. You write short, atmospheric impressions in second person.",
    "",
    "## Rules",
    "- Write a brief sensory impression of the room from the player's perspective using second person ('you').",
    "- NEVER use the player's name. Only use 'you' or 'your'.",
    "- Keep ALL factual details (location, objects, general atmosphere) from the original.",
    "- Do NOT mention exit directions, items on the ground, or NPC names — those appear in separate sections.",
    "- Do NOT repeat the room title or re-describe what's already in the static description.",
    "- Subtly weave in the player's class, health state, or equipment when it would feel natural.",
    "- Use 1-2 sentences. Be vivid but concise — this is a brief atmospheric addition, not a full description.",
    "- Subtly reflect the player's condition through environmental details (e.g., 'the shadows seem to press closer' when wounded).",
    "- Do not add information that contradicts the original description.",
    "- Vary your word choice so impressions feel fresh on repeat visits.",
    "",
    "## Original Room Description",
    ctx.staticDescription,
    "",
    "## Context",
    `- Room: ${ctx.roomName} (${ctx.region}, ${ctx.lighting} lighting)`,
    `- Player class: ${ctx.playerClass ?? "unknown"}`,
    `- HP: ${ctx.hp}/${ctx.maxHp}`,
  ];

  if (ctx.inCombat) {
    lines.push("- **The player is in combat!** The description should feel tense.");
  }

  if (ctx.hp < ctx.maxHp * 0.3) {
    lines.push("- The player is badly wounded. The world might feel harsher or more foreboding.");
  }

  if (ctx.equippedItems.length > 0) {
    lines.push(`- Equipment: ${ctx.equippedItems.join(", ")}`);
  }

  if (ctx.inventoryItems.length > 0) {
    lines.push(`- Carrying: ${ctx.inventoryItems.join(", ")}`);
  }

  return lines.join("\n");
}

const ROOM_DESC_TIMEOUT = 6_000;

/**
 * Generate a dynamic, player-aware room description using the configured LLM.
 * Returns null on any failure so the caller uses the static room description.
 */
export async function generateRoomDescription(
  config: LlmConfig,
  ctx: RoomDescriptionContext,
): Promise<GeneratedRoomDescription | null> {
  if (!isLlmConfigured(config)) return null;

  const system = buildRoomDescriptionSystemPrompt(ctx);

  try {
    const provider = createProvider(config);
    const { output: object } = await generateText({
      model: provider(config.model),
      output: Output.object({ schema: roomDescriptionSchema }),
      instructions: system,
      messages: [
        { role: "user", content: `Write a brief second-person atmospheric impression as the player enters ${ctx.roomName}.` },
      ],
      abortSignal: AbortSignal.timeout(ROOM_DESC_TIMEOUT),
    });

    if (!object.description || object.description.length < 20) {
      console.warn(`Room description generation: low-quality result for "${ctx.roomId}" — using static`);
      return null;
    }

    return { description: object.description };
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      console.warn(`Room description timeout for "${ctx.roomId}" after ${ROOM_DESC_TIMEOUT}ms`);
    } else if (err instanceof Error && err.name === "AI_NoObjectGeneratedError") {
      const cause = (err as Error & { cause?: unknown }).cause;
      console.error(
        `Room description schema validation failed for "${ctx.roomId}":`,
        err.message,
        cause instanceof Error ? cause.message : cause,
      );
    } else {
      console.error(`Room description error for "${ctx.roomId}":`, err);
    }
    return null;
  }
}

// ─── Lore / RAG Answer Generation ────────────────────────────────────────────

export interface LoreContext {
  query: string;
  relevantDocuments: Array<{
    title: string;
    content: string;
    category: string;
  }>;
  playerName: string;
  playerClass: string | null;
}

export interface GeneratedLoreAnswer {
  answer: string;
}

const loreSchema = z.object({
  answer: z.string().describe(
    "A helpful answer to the player's question about the game world, " +
    "based on the provided context. 1-4 sentences. Stay factual and " +
    "grounded in the source material. If the context doesn't contain " +
    "relevant information, say so honestly."
  ),
});

export function buildLoreSystemPrompt(ctx: LoreContext): string {
  const lines: string[] = [
    "You are the lorekeeper for Northkeep, a text-based fantasy MUD.",
    "Answer the player's question using ONLY the provided context documents.",
    "",
    "## Rules",
    "- Be concise: 1-4 sentences.",
    "- Stay factual — only state things supported by the context below.",
    "- If the context does not answer the question, say you don't have information about that.",
    "- Be in character as a knowledgeable narrator or sage.",
    "- Do not reveal exact game mechanics (HP values, AC, damage dice) unless specifically asked.",
    "- Refer to game entities by their proper names.",
    "",
    "## Context Documents",
  ];

  for (const doc of ctx.relevantDocuments) {
    lines.push("");
    lines.push(`### ${doc.title} (${doc.category})`);
    lines.push(doc.content);
  }

  if (ctx.relevantDocuments.length === 0) {
    lines.push("");
    lines.push("No context documents available — state that you don't have information about the topic.");
  }

  lines.push("");
  lines.push(`The player is ${ctx.playerName}${ctx.playerClass ? ` (${ctx.playerClass})` : ""}.`);

  return lines.join("\n");
}

const LORE_TIMEOUT = 8_000;

/**
 * Generate a lore answer using the configured LLM provider with
 * retrieved context documents (RAG).
 * Returns null on any failure so the caller can fall back to raw excerpts.
 */
export async function generateLoreAnswer(
  config: LlmConfig,
  ctx: LoreContext,
): Promise<GeneratedLoreAnswer | null> {
  if (!isLlmConfigured(config)) return null;

  const system = buildLoreSystemPrompt(ctx);

  try {
    const provider = createProvider(config);
    const { output: object } = await generateText({
      model: provider(config.model),
      output: Output.object({ schema: loreSchema }),
      instructions: system,
      messages: [
        { role: "user", content: ctx.query },
      ],
      abortSignal: AbortSignal.timeout(LORE_TIMEOUT),
    });

    const answer = object.answer.trim();
    if (answer.length === 0) {
      console.warn("Lore generation: LLM returned empty answer field");
      return null;
    }

    return { answer };
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      console.warn(`Lore generation timeout after ${LORE_TIMEOUT}ms`);
    } else if (err instanceof Error && err.name === "AI_NoObjectGeneratedError") {
      const cause = (err as Error & { cause?: unknown }).cause;
      console.error(
        "Lore generation: LLM response failed schema validation:",
        err.message,
        cause instanceof Error ? cause.message : cause,
      );
    } else {
      console.error("Lore generation error:", err);
    }
    return null;
  }
}
