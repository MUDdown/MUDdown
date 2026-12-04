import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { server, bridge } from "../src/server.js";

// Exercises the real McpServer over an in-memory transport so tool schemas
// go through the same zod → JSON Schema conversion and input validation that
// MCP clients see. The game-server bridge is stubbed; no WebSocket is opened.

const client = new Client({ name: "server-test", version: "0.0.0" });
const sendCommand = vi.spyOn(bridge, "sendCommand");
let tools: Map<string, Tool>;

beforeAll(async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
});

afterAll(async () => {
  await client.close();
  await server.close();
});

beforeEach(() => {
  sendCommand.mockReset();
  sendCommand.mockImplementation(async (command: string) => `ok: ${command}`);
});

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as { type: string; text?: string }[];
  return content.map((c) => c.text ?? "").join("");
}

// ─── tools/list schemas ──────────────────────────────────────────────────────

describe("tool schemas", () => {
  it("registers every tool", () => {
    expect([...tools.keys()].sort()).toEqual([
      "attack", "available_actions", "combine", "drop", "equip", "examine",
      "game_command", "get", "go", "inventory", "look", "lore", "say", "talk",
      "unequip", "use",
    ]);
  });

  it("marks single string arguments as required strings", () => {
    const schema = tools.get("go")!.inputSchema;
    expect(schema.type).toBe("object");
    expect(schema.properties).toMatchObject({
      direction: { type: "string", description: "The direction to move" },
    });
    expect(schema.required).toEqual(["direction"]);
  });

  it("exposes the unequip slot as an enum", () => {
    const schema = tools.get("unequip")!.inputSchema;
    expect(schema.properties).toMatchObject({
      slot: { type: "string", enum: ["weapon", "armor", "accessory"] },
    });
    expect(schema.required).toEqual(["slot"]);
  });

  it("leaves optional arguments out of required", () => {
    const use = tools.get("use")!.inputSchema;
    expect(Object.keys(use.properties ?? {}).sort()).toEqual(["item", "target"]);
    expect(use.required).toEqual(["item"]);

    const talk = tools.get("talk")!.inputSchema;
    expect(Object.keys(talk.properties ?? {}).sort()).toEqual(["message", "npc"]);
    expect(talk.required).toEqual(["npc"]);
  });

  it("requires both items for combine", () => {
    expect([...(tools.get("combine")!.inputSchema.required ?? [])].sort()).toEqual(["item1", "item2"]);
  });

  it("gives no-argument tools an empty object schema", () => {
    for (const name of ["look", "inventory", "available_actions"]) {
      const schema = tools.get(name)!.inputSchema;
      expect(schema.type).toBe("object");
      expect(schema.properties ?? {}).toEqual({});
      expect(schema.required ?? []).toEqual([]);
    }
  });
});

// ─── tools/call input handling ───────────────────────────────────────────────

describe("tool calls", () => {
  it("sends the command for valid required arguments", async () => {
    const result = await client.callTool({ name: "go", arguments: { direction: " north " } });
    expect(result.isError).toBeFalsy();
    expect(sendCommand).toHaveBeenCalledWith("go north");
    expect(textOf(result)).toBe("ok: go north");
  });

  it("rejects a missing required argument before reaching the bridge", async () => {
    const result = await client.callTool({ name: "go", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it("rejects a wrongly typed argument before reaching the bridge", async () => {
    const result = await client.callTool({ name: "examine", arguments: { target: 42 } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it("accepts each unequip slot and rejects other values", async () => {
    for (const slot of ["weapon", "armor", "accessory"]) {
      const result = await client.callTool({ name: "unequip", arguments: { slot } });
      expect(result.isError).toBeFalsy();
      expect(sendCommand).toHaveBeenLastCalledWith(`unequip ${slot}`);
    }

    sendCommand.mockClear();
    const bad = await client.callTool({ name: "unequip", arguments: { slot: "hat" } });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toMatch(/Input validation error/);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it("handles optional arguments when present and absent", async () => {
    await client.callTool({ name: "use", arguments: { item: "bread" } });
    expect(sendCommand).toHaveBeenLastCalledWith("use bread");

    await client.callTool({ name: "use", arguments: { item: "key", target: "door" } });
    expect(sendCommand).toHaveBeenLastCalledWith("use key door");

    await client.callTool({ name: "talk", arguments: { npc: "crier" } });
    expect(sendCommand).toHaveBeenLastCalledWith("talk crier");

    await client.callTool({ name: "talk", arguments: { npc: "crier", message: "hello" } });
    expect(sendCommand).toHaveBeenLastCalledWith("talk crier hello");
  });

  it("calls no-argument tools with no arguments", async () => {
    const result = await client.callTool({ name: "look", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(sendCommand).toHaveBeenCalledWith("look");
  });

  it("reports bridge failures as tool errors", async () => {
    sendCommand.mockRejectedValueOnce(new Error("Not connected"));
    const result = await client.callTool({ name: "say", arguments: { message: "hi" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Command failed: Not connected");
  });
});
