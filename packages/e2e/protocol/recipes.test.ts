import { startServer } from "@muddown/harness";
import { expect, it } from "vitest";
import { FIXTURE_WORLD } from "./helpers.js";

// Combining consumes ingredients from the room, so each test gets its own server.

it("combine turns the oak stick and flint shard into a flint axe", async () => {
  const server = await startServer({ worldDir: FIXTURE_WORLD });
  try {
    const s = await server.connect();
    await s.command("take oak stick");
    await s.command("take flint shard");

    const r = await s.command("combine oak stick with flint shard");
    expect(r.replies.map((m) => m.type)).toEqual(["narrative", "system"]);
    expect(r.replies[0].muddown).toBe(
      "You bind the flint shard to the oak stick, making a **flint axe**.\n\nYou now have: **Flint Axe**",
    );
    expect(r.replies[1].meta?.inventoryState).toEqual({
      items: [{ id: "flint-axe", name: "Flint Axe", equippable: false, usable: false }],
      equipped: { weapon: null, armor: null, accessory: null },
    });
  } finally {
    await server.stop();
  }
});

it("combine with one ingredient missing is refused", async () => {
  const server = await startServer({ worldDir: FIXTURE_WORLD });
  try {
    const s = await server.connect();
    await s.command("take oak stick");
    await s.command("go north");

    const r = await s.command("combine oak stick with flint shard");
    expect(r.replies.map((m) => m.type)).toEqual(["system"]);
    expect(r.text).toBe(
      ":::system{type=\"notification\"}\nYou don't see **flint shard** here and don't have it.\n:::",
    );

    const inv = await s.command("inventory");
    expect(inv.text).toContain("[Oak Stick](item:oak-stick)");
  } finally {
    await server.stop();
  }
});
