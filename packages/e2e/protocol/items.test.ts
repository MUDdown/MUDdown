import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

const BRASS_KEY = { id: "brass-key", name: "Brass Key", equippable: false, usable: false };

// Tests that take an item put it back, so no test depends on another's state.

it("take, inventory, look and drop agree about where the brass key is", async () => {
  const s = await ctx.server.connect();
  await s.command("go north");

  const take = await s.command("take brass key");
  expect(take.replies.map((m) => m.type)).toEqual(["system", "system"]);
  expect(take.replies[0].muddown).toContain("You pick up the **Brass Key**.");
  expect(take.replies[1]).toMatchObject({
    muddown: "",
    meta: {
      inventoryState: {
        items: [BRASS_KEY],
        equipped: { weapon: null, armor: null, accessory: null },
      },
    },
  });

  const gone = await s.command("look");
  expect(gone.text).not.toContain("item:brass-key");

  const inv = await s.command("inventory");
  expect(inv.text).toContain("[Brass Key](item:brass-key)");

  const drop = await s.command("drop brass key");
  expect(drop.replies[0].muddown).toContain("You drop the **Brass Key**.");
  expect(drop.replies[1].meta?.inventoryState).toEqual({
    items: [],
    equipped: { weapon: null, armor: null, accessory: null },
  });

  const back = await s.command("look");
  expect(back.text).toContain("[Brass Key](item:brass-key)");
});

it("a fixed item cannot be taken", async () => {
  const s = await ctx.server.connect();
  await s.command("go north");
  const r = await s.command("take stone anvil");
  expect(r.replies.map((m) => m.type)).toEqual(["system"]);
  expect(r.text).toBe(":::system{type=\"notification\"}\nThe **Stone Anvil** can't be picked up.\n:::");
});

it("an item that is not here cannot be taken", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("take unicorn");
  expect(r.replies.map((m) => m.type)).toEqual(["system"]);
  expect(r.text).toBe(":::system{type=\"notification\"}\nYou don't see **unicorn** here.\n:::");
});
