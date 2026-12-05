import { startServer } from "@muddown/harness";
import { expect, it } from "vitest";
import { FIXTURE_WORLD, useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

it("greets a guest and shows the starting room", async () => {
  const s = await ctx.server.connect();
  expect(s.messages.map((m) => m.type)).toEqual(["system", "room", "system"]);
  expect(s.messages[0].muddown).toMatch(/:::system\{type="welcome"\}/);
  expect(s.messages[1].muddown).toContain('id="town-square"');
});

it("marks the end of the connect burst with ready and an empty inventory state", async () => {
  const s = await ctx.server.connect();
  expect(s.messages[2]).toMatchObject({ type: "system", muddown: "", meta: { ready: true } });
  expect(s.messages[2].meta?.inventoryState).toEqual({
    items: [],
    equipped: { weapon: null, armor: null, accessory: null },
  });
});

it("acknowledges a command with its id", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("look");
  const ack = r.envelopes.at(-1);
  expect(ack).toMatchObject({ type: "system", muddown: "", meta: { commandDone: true } });
  expect(typeof ack?.meta?.commandId).toBe("string");
});

// Guest names come from the seeded random stream in connection order, so this test gets its own server.
it("gives a guest a deterministic name under a fixed seed", async () => {
  const server = await startServer({ worldDir: FIXTURE_WORLD, seed: 1 });
  try {
    const s = await server.connect();
    expect(s.messages[0].muddown).toContain("**Welcome to Northkeep**, Adventurer-6643!");
  } finally {
    await server.stop();
  }
});
