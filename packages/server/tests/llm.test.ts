import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NpcDefinition } from "@muddown/shared";

// Mock the AI SDK before importing llm.ts
vi.mock("ai", () => ({
  generateText: vi.fn(),
  Output: { object: (options: unknown) => options },
}));

vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: vi.fn(() => vi.fn((model: string) => ({ modelId: model }))),
}));

import { generateText } from "ai";
import {
  getLlmConfig,
  isLlmConfigured,
  generateNpcDialogue,
  generateHint,
  generateRoomDescription,
  generateLoreAnswer,
  buildLoreSystemPrompt,
} from "../src/llm.js";
import type {
  ConversationMessage,
  PlayerContext,
  GeneratedDialogue,
  HintContext,
  GeneratedHint,
  RoomDescriptionContext,
  GeneratedRoomDescription,
  LoreContext,
  GeneratedLoreAnswer,
} from "../src/llm.js";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeNpc(overrides: Partial<NpcDefinition> = {}): NpcDefinition {
  return {
    id: "crier",
    name: "Town Crier",
    description: "A stout man in a feathered cap.",
    location: "town-square",
    dialogue: {
      start: {
        text: "Hear ye!",
        mood: "enthusiastic",
        responses: [{ text: "Hi", next: null }],
      },
    },
    ...overrides,
  };
}

function makeCtx(overrides: Partial<PlayerContext> = {}): PlayerContext {
  return {
    playerName: "Tester",
    playerClass: "warrior",
    currentRoom: "town-square",
    roomName: "Town Square",
    inventory: [],
    ...overrides,
  };
}

const GOOD_RESPONSE: GeneratedDialogue = {
  speech: "Hello there, traveller!",
  mood: "friendly",
  narrative: "The crier waves his bell.",
  responses: ["Tell me more.", "Goodbye."],
  endConversation: false,
};

// ─── getLlmConfig ────────────────────────────────────────────────────────────

describe("getLlmConfig", () => {
  const envBackup: Record<string, string | undefined> = {};

  beforeEach(() => {
    envBackup.LLM_PROVIDER = process.env.LLM_PROVIDER;
    envBackup.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
    envBackup.LLM_MODEL = process.env.LLM_MODEL;
  });

  afterEach(() => {
    process.env.LLM_PROVIDER = envBackup.LLM_PROVIDER;
    process.env.ANTHROPIC_API_KEY = envBackup.ANTHROPIC_API_KEY;
    process.env.LLM_MODEL = envBackup.LLM_MODEL;
  });

  it("returns 'none' when LLM_PROVIDER is not set and no API key", () => {
    delete process.env.LLM_PROVIDER;
    delete process.env.ANTHROPIC_API_KEY;
    const config = getLlmConfig();
    expect(config.provider).toBe("none");
    expect(config.model).toBe("");
  });

  it("auto-detects anthropic when ANTHROPIC_API_KEY is set without LLM_PROVIDER", () => {
    delete process.env.LLM_PROVIDER;
    delete process.env.LLM_MODEL;
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    const config = getLlmConfig();
    expect(config.provider).toBe("anthropic");
    expect(config.model).toBe("claude-haiku-4-5-20251001");
  });

  it("returns 'none' when LLM_PROVIDER is explicitly 'none'", () => {
    process.env.LLM_PROVIDER = "none";
    const config = getLlmConfig();
    expect(config.provider).toBe("none");
  });

  it("configures anthropic with default model", () => {
    process.env.LLM_PROVIDER = "anthropic";
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    delete process.env.LLM_MODEL;
    const config = getLlmConfig();
    expect(config.provider).toBe("anthropic");
    expect(config.model).toBe("claude-haiku-4-5-20251001");
  });

  it("honours LLM_MODEL override", () => {
    process.env.LLM_PROVIDER = "anthropic";
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    process.env.LLM_MODEL = "claude-haiku-3";
    const config = getLlmConfig();
    expect(config.model).toBe("claude-haiku-3");
  });

  it("falls back to 'none' when API key is missing", () => {
    process.env.LLM_PROVIDER = "anthropic";
    delete process.env.ANTHROPIC_API_KEY;
    const config = getLlmConfig();
    expect(config.provider).toBe("none");
  });
});

// ─── isLlmConfigured ────────────────────────────────────────────────────────

describe("isLlmConfigured", () => {
  it("returns false for provider 'none'", () => {
    expect(isLlmConfigured({ provider: "none", model: "" })).toBe(false);
  });

  it("returns true for provider 'anthropic'", () => {
    expect(isLlmConfigured({ provider: "anthropic", model: "claude-sonnet-4-20250514" })).toBe(true);
  });
});

// ─── generateNpcDialogue ─────────────────────────────────────────────────────

describe("generateNpcDialogue", () => {
  const anthropicConfig = { provider: "anthropic" as const, model: "claude-sonnet-4-20250514" };
  const noneConfig = { provider: "none" as const, model: "" };
  const mockedGenerateText = vi.mocked(generateText);

  beforeEach(() => {
    mockedGenerateText.mockReset();
  });

  it("returns null when provider is 'none'", async () => {
    const result = await generateNpcDialogue(
      noneConfig,
      makeNpc(),
      makeCtx(),
      [],
      null,
    );
    expect(result).toBeNull();
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it("returns generated dialogue on success", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_RESPONSE,
      toJsonResponse: vi.fn(),
    } as any);

    const result = await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A friendly town crier." }),
      makeCtx(),
      [],
      null,
    );

    expect(result).toEqual(GOOD_RESPONSE);
    expect(mockedGenerateText).toHaveBeenCalledOnce();
  });

  it("passes endConversation: true through unmodified", async () => {
    const farewellResponse: GeneratedDialogue = {
      ...GOOD_RESPONSE,
      endConversation: true,
      speech: "Farewell, traveller. Safe roads to you.",
    };
    mockedGenerateText.mockResolvedValueOnce({
      output: farewellResponse,
    } as any);

    const result = await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A friendly town crier." }),
      makeCtx(),
      [],
      "Goodbye",
    );

    expect(result).not.toBeNull();
    expect(result!.endConversation).toBe(true);
    expect(result!.speech).toBe("Farewell, traveller. Safe roads to you.");
  });

  it("passes conversation history and player message to the model", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_RESPONSE,
    } as any);

    const history: ConversationMessage[] = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Greetings!" },
    ];

    await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A crier." }),
      makeCtx(),
      history,
      "What news?",
    );

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.messages).toHaveLength(3);
    expect(call.messages[0]).toEqual({ role: "user", content: "Hello" });
    expect(call.messages[1]).toEqual({ role: "assistant", content: "Greetings!" });
    expect(call.messages[2]).toEqual({ role: "user", content: "What news?" });
  });

  it("generates an intro prompt when playerMessage is null", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_RESPONSE,
    } as any);

    await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A crier." }),
      makeCtx({ playerName: "Ada", playerClass: "mage" }),
      [],
      null,
    );

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.messages).toHaveLength(1);
    expect(call.messages[0].content).toContain("Ada");
    expect(call.messages[0].content).toContain("mage");
  });

  it("uses 'traveller' in intro prompt when playerClass is null", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_RESPONSE,
    } as any);

    await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A crier." }),
      makeCtx({ playerClass: null }),
      [],
      null,
    );

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.messages[0].content).toContain("traveller");
  });

  it("returns null on API error", async () => {
    mockedGenerateText.mockRejectedValueOnce(new Error("API rate limit"));

    const result = await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A crier." }),
      makeCtx(),
      [],
      "Hello",
    );

    expect(result).toBeNull();
  });

  it("returns null on timeout (TimeoutError)", async () => {
    const timeoutError = new DOMException("signal timed out", "TimeoutError");
    mockedGenerateText.mockRejectedValueOnce(timeoutError);

    const result = await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A crier." }),
      makeCtx(),
      [],
      "Hello",
    );

    expect(result).toBeNull();
  });

  it("returns null when response has empty speech", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: { ...GOOD_RESPONSE, speech: "" },
    } as any);

    const result = await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A crier." }),
      makeCtx(),
      [],
      "Hello",
    );

    expect(result).toBeNull();
  });

  it("returns null when response has fewer than 2 responses", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: { ...GOOD_RESPONSE, responses: ["Goodbye."] },
    } as any);

    const result = await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A crier." }),
      makeCtx(),
      [],
      "Hello",
    );

    expect(result).toBeNull();
  });

  it("includes inventory in system prompt when player has items", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_RESPONSE,
    } as any);

    await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ backstory: "A crier." }),
      makeCtx({ inventory: ["rusty sword", "bread"] }),
      [],
      "Hello",
    );

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("rusty sword");
    expect(call.instructions).toContain("bread");
  });

  it("includes NPC name in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_RESPONSE,
    } as any);

    await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ name: "Gorath the Smith", backstory: "A blacksmith." }),
      makeCtx(),
      [],
      "Hello",
    );

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("Gorath the Smith");
  });

  it("uses description as fallback when backstory is absent", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_RESPONSE,
    } as any);

    await generateNpcDialogue(
      anthropicConfig,
      makeNpc({ description: "A weathered fisherman with salt-stiff clothes." }),
      makeCtx(),
      [],
      "Hello",
    );

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("A weathered fisherman with salt-stiff clothes.");
  });
});

// ─── generateHint ────────────────────────────────────────────────────────────

describe("generateHint", () => {
  const anthropicConfig = { provider: "anthropic" as const, model: "claude-haiku-4-5-20251001" };
  const noneConfig = { provider: "none" as const, model: "" };
  const mockedGenerateText = vi.mocked(generateText);

  function makeHintCtx(overrides: Partial<HintContext> = {}): HintContext {
    return {
      playerName: "Tester",
      playerClass: "warrior",
      roomName: "Town Square",
      roomDescription: "A bustling town square.",
      exits: ["north", "south"],
      npcs: ["Town Crier"],
      roomItems: ["Rusty Key"],
      inventoryItems: ["Bread"],
      inCombat: false,
      hp: 20,
      maxHp: 20,
      ...overrides,
    };
  }

  const GOOD_HINT: GeneratedHint = {
    hint: "The Town Crier might have news for you. Try talking to them!",
    suggestedCommands: ["talk crier", "examine rusty key"],
  };

  beforeEach(() => {
    mockedGenerateText.mockReset();
  });

  it("returns null when provider is 'none'", async () => {
    const result = await generateHint(noneConfig, makeHintCtx());
    expect(result).toBeNull();
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it("returns generated hint on success", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_HINT,
    } as any);

    const result = await generateHint(anthropicConfig, makeHintCtx());
    expect(result).toEqual(GOOD_HINT);
    expect(mockedGenerateText).toHaveBeenCalledOnce();
  });

  it("includes room name and NPCs in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_HINT,
    } as any);

    await generateHint(anthropicConfig, makeHintCtx());

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("Town Square");
    expect(call.instructions).toContain("Town Crier");
  });

  it("includes combat state in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_HINT,
    } as any);

    await generateHint(anthropicConfig, makeHintCtx({ inCombat: true }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("combat");
  });

  it("includes inventory in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_HINT,
    } as any);

    await generateHint(anthropicConfig, makeHintCtx({ inventoryItems: ["Rusty Sword", "Bread"] }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("Rusty Sword");
    expect(call.instructions).toContain("Bread");
  });

  it("returns null on API error", async () => {
    mockedGenerateText.mockRejectedValueOnce(new Error("API rate limit"));

    const result = await generateHint(anthropicConfig, makeHintCtx());
    expect(result).toBeNull();
  });

  it("returns null on timeout", async () => {
    const timeoutError = new DOMException("signal timed out", "TimeoutError");
    mockedGenerateText.mockRejectedValueOnce(timeoutError);

    const result = await generateHint(anthropicConfig, makeHintCtx());
    expect(result).toBeNull();
  });

  it("returns null when hint is empty", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: { hint: "", suggestedCommands: ["look"] },
    } as any);

    const result = await generateHint(anthropicConfig, makeHintCtx());
    expect(result).toBeNull();
  });

  it("returns successfully when suggestedCommands is empty", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: { hint: "Explore the area.", suggestedCommands: [] },
    } as any);

    const result = await generateHint(anthropicConfig, makeHintCtx());
    expect(result).not.toBeNull();
    expect(result!.suggestedCommands).toHaveLength(0);
  });

  it("omits class from system prompt when playerClass is null", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_HINT,
    } as any);

    await generateHint(anthropicConfig, makeHintCtx({ playerClass: null }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).not.toContain("null");
    expect(call.instructions).not.toContain("(null)");
  });

  it("caps suggestedCommands at 3 even if LLM returns more", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: { hint: "Try everything.", suggestedCommands: ["a", "b", "c", "d", "e"] },
    } as any);

    const result = await generateHint(anthropicConfig, makeHintCtx());
    expect(result).not.toBeNull();
    expect(result!.suggestedCommands).toHaveLength(3);
    expect(result!.suggestedCommands).toEqual(["a", "b", "c"]);
  });

  it("returns null on AI_NoObjectGeneratedError (schema validation failure)", async () => {
    const schemaErr = Object.assign(new Error("No object generated: response did not match schema."), {
      name: "AI_NoObjectGeneratedError",
      cause: new Error("unexpected token"),
    });
    mockedGenerateText.mockRejectedValueOnce(schemaErr);
    const result = await generateHint(anthropicConfig, makeHintCtx());
    expect(result).toBeNull();
  });

  it("omits exits, NPCs, and items sections when context arrays are empty", async () => {
    mockedGenerateText.mockResolvedValueOnce({ output: GOOD_HINT } as any);
    await generateHint(anthropicConfig, makeHintCtx({ exits: [], npcs: [], roomItems: [] }));
    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).not.toContain("Exits:");
    expect(call.instructions).not.toContain("NPCs here:");
    expect(call.instructions).not.toContain("Items on ground:");
  });

  it("omits combat line when player is not in combat", async () => {
    mockedGenerateText.mockResolvedValueOnce({ output: GOOD_HINT } as any);
    await generateHint(anthropicConfig, makeHintCtx({ inCombat: false }));
    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).not.toContain("in combat");
  });
});

// ─── generateRoomDescription ─────────────────────────────────────────────────

describe("generateRoomDescription", () => {
  const anthropicConfig = { provider: "anthropic" as const, model: "claude-haiku-4-5-20251001" };
  const noneConfig = { provider: "none" as const, model: "" };
  const mockedGenerateText = vi.mocked(generateText);

  function makeRoomCtx(overrides: Partial<RoomDescriptionContext> = {}): RoomDescriptionContext {
    return {
      roomId: "town-square",
      roomName: "Town Square",
      staticDescription: "A bustling cobblestone square at the heart of Northkeep.",
      lighting: "bright",
      region: "northkeep",
      exits: ["north", "south", "east", "west"],
      playerName: "Tester",
      playerClass: "warrior",
      hp: 20,
      maxHp: 20,
      inventoryItems: [],
      equippedItems: [],
      inCombat: false,
      ...overrides,
    };
  }

  const GOOD_DESC: GeneratedRoomDescription = {
    description: "You step into the bustling cobblestone square. The scent of fresh bread fills the air as colorful merchant stalls stretch before you.",
  };

  beforeEach(() => {
    mockedGenerateText.mockReset();
  });

  it("returns null when provider is 'none'", async () => {
    const result = await generateRoomDescription(noneConfig, makeRoomCtx());
    expect(result).toBeNull();
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it("returns generated description on success", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    const result = await generateRoomDescription(anthropicConfig, makeRoomCtx());
    expect(result).toEqual(GOOD_DESC);
    expect(mockedGenerateText).toHaveBeenCalledOnce();
  });

  it("includes static description and player context in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    await generateRoomDescription(anthropicConfig, makeRoomCtx({
      playerName: "Ada",
      playerClass: "mage",
    }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("A bustling cobblestone square");
    expect(call.instructions).toContain("mage");
    expect(call.instructions).not.toContain("Ada");
  });

  it("includes combat state in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    await generateRoomDescription(anthropicConfig, makeRoomCtx({ inCombat: true }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("combat");
  });

  it("system prompt requires second-person and forbids player name", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    await generateRoomDescription(anthropicConfig, makeRoomCtx({ playerName: "Gandalf" }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("second person");
    expect(call.instructions).toContain("NEVER use the player's name");
    expect(call.instructions).not.toContain("Gandalf");
    expect(call.instructions).not.toContain("impersonal present tense");
  });

  it("includes low-health warning in system prompt when HP is below 30%", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    await generateRoomDescription(anthropicConfig, makeRoomCtx({ hp: 4, maxHp: 20 }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("badly wounded");
  });

  it("includes equipped items in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    await generateRoomDescription(anthropicConfig, makeRoomCtx({
      equippedItems: ["Iron Sword (weapon)", "Leather Armor (armor)"],
    }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("Iron Sword (weapon)");
    expect(call.instructions).toContain("Leather Armor (armor)");
  });

  it("includes inventory items in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    await generateRoomDescription(anthropicConfig, makeRoomCtx({
      inventoryItems: ["Health Potion", "Torch"],
    }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("Health Potion");
    expect(call.instructions).toContain("Torch");
  });

  it("returns null on API error", async () => {
    mockedGenerateText.mockRejectedValueOnce(new Error("API rate limit"));

    const result = await generateRoomDescription(anthropicConfig, makeRoomCtx());
    expect(result).toBeNull();
  });

  it("returns null on timeout", async () => {
    const timeoutError = new DOMException("signal timed out", "TimeoutError");
    mockedGenerateText.mockRejectedValueOnce(timeoutError);

    const result = await generateRoomDescription(anthropicConfig, makeRoomCtx());
    expect(result).toBeNull();
  });

  it("returns null when description is too short", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: { description: "Short." },
    } as any);

    const result = await generateRoomDescription(anthropicConfig, makeRoomCtx());
    expect(result).toBeNull();
  });

  it("returns null when description is exactly 19 chars (boundary below minimum)", async () => {
    const desc = "A".repeat(19); // 19 chars, just under the 20-char threshold
    mockedGenerateText.mockResolvedValueOnce({
      output: { description: desc },
    } as any);

    const result = await generateRoomDescription(anthropicConfig, makeRoomCtx());
    expect(result).toBeNull();
  });

  it("returns valid result when description is exactly 20 chars (boundary at minimum)", async () => {
    const desc = "A".repeat(20); // 20 chars, exactly at the threshold
    mockedGenerateText.mockResolvedValueOnce({
      output: { description: desc },
    } as any);

    const result = await generateRoomDescription(anthropicConfig, makeRoomCtx());
    expect(result).not.toBeNull();
    expect(result!.description).toBe(desc);
  });

  it("returns null when description is empty", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: { description: "" },
    } as any);

    const result = await generateRoomDescription(anthropicConfig, makeRoomCtx());
    expect(result).toBeNull();
  });

  it("omits class from system prompt when playerClass is null", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    await generateRoomDescription(anthropicConfig, makeRoomCtx({ playerClass: null }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).not.toContain("null");
    expect(call.instructions).not.toContain("(null)");
  });

  it("user message includes room name and formatting requirements", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_DESC,
    } as any);

    await generateRoomDescription(anthropicConfig, makeRoomCtx({ roomName: "Iron Gate" }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.messages[0].content).toContain("Iron Gate");
    expect(call.messages[0].content).not.toContain("Tester");
    expect(call.messages[0].content).toContain("second-person");
    expect(call.messages[0].content).toContain("atmospheric impression");
  });

  it("returns null on AI_NoObjectGeneratedError (schema validation failure)", async () => {
    const schemaErr = Object.assign(new Error("No object generated: response did not match schema."), {
      name: "AI_NoObjectGeneratedError",
      cause: new Error("unexpected token"),
    });
    mockedGenerateText.mockRejectedValueOnce(schemaErr);
    const result = await generateRoomDescription(anthropicConfig, makeRoomCtx());
    expect(result).toBeNull();
  });
});

// ─── generateLoreAnswer ──────────────────────────────────────────────────────

describe("generateLoreAnswer", () => {
  const anthropicConfig = { provider: "anthropic" as const, model: "claude-haiku-4-5-20251001" };
  const noneConfig = { provider: "none" as const, model: "" };
  const mockedGenerateText = vi.mocked(generateText);

  function makeLoreCtx(overrides: Partial<LoreContext> = {}): LoreContext {
    return {
      query: "Where is the blacksmith?",
      relevantDocuments: [
        { title: "Forge", content: "A hot forge with anvils and hammers.", category: "room" },
        { title: "Blacksmith", content: "A burly smith who repairs weapons.", category: "npc" },
      ],
      playerName: "Tester",
      playerClass: "warrior",
      ...overrides,
    };
  }

  const GOOD_ANSWER: GeneratedLoreAnswer = {
    answer: "The blacksmith can be found at the Forge, where he repairs weapons at his anvil.",
  };

  beforeEach(() => {
    mockedGenerateText.mockReset();
  });

  it("returns null when provider is 'none'", async () => {
    const result = await generateLoreAnswer(noneConfig, makeLoreCtx());
    expect(result).toBeNull();
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it("returns a generated answer on success", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_ANSWER,
    } as any);

    const result = await generateLoreAnswer(anthropicConfig, makeLoreCtx());
    expect(mockedGenerateText).toHaveBeenCalledOnce();
    expect(result).toEqual(GOOD_ANSWER);
  });

  it("passes the query as the user message", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_ANSWER,
    } as any);

    await generateLoreAnswer(anthropicConfig, makeLoreCtx({ query: "Who is the town crier?" }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.messages[0].content).toBe("Who is the town crier?");
  });

  it("includes context documents in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_ANSWER,
    } as any);

    await generateLoreAnswer(anthropicConfig, makeLoreCtx());

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("Forge");
    expect(call.instructions).toContain("A hot forge with anvils and hammers.");
    expect(call.instructions).toContain("Blacksmith");
    expect(call.instructions).toContain("(room)");
    expect(call.instructions).toContain("(npc)");
  });

  it("includes player info in system prompt", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_ANSWER,
    } as any);

    await generateLoreAnswer(anthropicConfig, makeLoreCtx({
      playerName: "Gandalf",
      playerClass: "mage",
    }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).toContain("Gandalf");
    expect(call.instructions).toContain("mage");
  });

  it("omits class from system prompt when playerClass is null", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: GOOD_ANSWER,
    } as any);

    await generateLoreAnswer(anthropicConfig, makeLoreCtx({ playerClass: null }));

    const call = mockedGenerateText.mock.calls[0][0] as any;
    expect(call.instructions).not.toContain("null");
    expect(call.instructions).not.toContain("(null)");
  });

  it("returns null when answer is empty", async () => {
    mockedGenerateText.mockResolvedValueOnce({
      output: { answer: "" },
    } as any);

    const result = await generateLoreAnswer(anthropicConfig, makeLoreCtx());
    expect(result).toBeNull();
  });

  it("returns null on timeout", async () => {
    const timeoutError = new DOMException("signal timed out", "TimeoutError");
    mockedGenerateText.mockRejectedValueOnce(timeoutError);

    const result = await generateLoreAnswer(anthropicConfig, makeLoreCtx());
    expect(result).toBeNull();
  });

  it("returns null on API error", async () => {
    mockedGenerateText.mockRejectedValueOnce(new Error("API rate limit"));

    const result = await generateLoreAnswer(anthropicConfig, makeLoreCtx());
    expect(result).toBeNull();
  });

  it("returns null on AI_NoObjectGeneratedError (schema validation failure)", async () => {
    const schemaErr = Object.assign(new Error("No object generated: response did not match schema."), {
      name: "AI_NoObjectGeneratedError",
      cause: new Error("unexpected token"),
    });
    mockedGenerateText.mockRejectedValueOnce(schemaErr);
    const result = await generateLoreAnswer(anthropicConfig, makeLoreCtx());
    expect(result).toBeNull();
  });
});

// ─── buildLoreSystemPrompt ───────────────────────────────────────────────────

describe("buildLoreSystemPrompt", () => {
  it("includes lorekeeper identity", () => {
    const prompt = buildLoreSystemPrompt({
      query: "test",
      relevantDocuments: [],
      playerName: "Tester",
      playerClass: null,
    });
    expect(prompt).toContain("lorekeeper");
  });

  it("includes all context document titles and content", () => {
    const prompt = buildLoreSystemPrompt({
      query: "test",
      relevantDocuments: [
        { title: "Market", content: "A bustling market.", category: "room" },
        { title: "Sword", content: "A sharp blade.", category: "item" },
      ],
      playerName: "Tester",
      playerClass: "rogue",
    });
    expect(prompt).toContain("Market");
    expect(prompt).toContain("A bustling market.");
    expect(prompt).toContain("Sword");
    expect(prompt).toContain("A sharp blade.");
    expect(prompt).toContain("(room)");
    expect(prompt).toContain("(item)");
  });

  it("includes player name and class", () => {
    const prompt = buildLoreSystemPrompt({
      query: "test",
      relevantDocuments: [],
      playerName: "Aragorn",
      playerClass: "ranger",
    });
    expect(prompt).toContain("Aragorn");
    expect(prompt).toContain("ranger");
  });

  it("handles null playerClass without 'null' in output", () => {
    const prompt = buildLoreSystemPrompt({
      query: "test",
      relevantDocuments: [],
      playerName: "Guest",
      playerClass: null,
    });
    expect(prompt).toContain("Guest");
    expect(prompt).not.toContain("null");
  });

  it("includes fallback message when relevantDocuments is empty", () => {
    const prompt = buildLoreSystemPrompt({
      query: "test",
      relevantDocuments: [],
      playerName: "Tester",
      playerClass: null,
    });
    expect(prompt).toContain("No context documents available");
  });

  it("omits fallback message when relevantDocuments is non-empty", () => {
    const prompt = buildLoreSystemPrompt({
      query: "test",
      relevantDocuments: [
        { title: "Forge", content: "A hot forge.", category: "room" },
      ],
      playerName: "Tester",
      playerClass: null,
    });
    expect(prompt).not.toContain("No context documents available");
  });
});
