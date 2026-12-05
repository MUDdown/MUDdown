import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

const SWORD = { id: "iron-sword", name: "Iron Sword", equippable: true, usable: false };

// Tests that take an item put it back, so no test depends on another's state.

it("equip puts the sword in the weapon slot and unequip frees it", async () => {
  const s = await ctx.server.connect();
  await s.command("go north");
  await s.command("take iron sword");

  const equip = await s.command("equip iron sword");
  expect(equip.replies[0].muddown).toContain("You equip the **Iron Sword**.");
  expect(equip.replies[1].meta?.inventoryState).toEqual({
    items: [SWORD],
    equipped: { weapon: { id: "iron-sword", name: "Iron Sword" }, armor: null, accessory: null },
  });

  const unequip = await s.command("unequip weapon");
  expect(unequip.replies[0].muddown).toContain("You unequip the **Iron Sword**.");
  expect(unequip.replies[1].meta?.inventoryState).toEqual({
    items: [SWORD],
    equipped: { weapon: null, armor: null, accessory: null },
  });

  await s.command("drop iron sword");
});

it("an item that is not equippable is refused", async () => {
  const s = await ctx.server.connect();
  await s.command("go north");
  await s.command("take brass key");

  const r = await s.command("equip brass key");
  expect(r.replies.map((m) => m.type)).toEqual(["system"]);
  expect(r.text).toBe(":::system{type=\"notification\"}\nThe **Brass Key** can't be equipped.\n:::");

  await s.command("drop brass key");
});
