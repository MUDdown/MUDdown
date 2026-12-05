import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer({ auth: true });

const BRASS_KEY = { id: "brass-key", name: "Brass Key", equippable: false, usable: false };

it("a seeded character connects under its own name with its saved inventory", async () => {
  const hero = ctx.server.seedCharacter({
    name: "Seedhero",
    currentRoom: "armory",
    inventory: ["brass-key"],
  });
  const s = await ctx.server.connect({ as: hero });

  expect(s.messages[0].muddown).toContain("**Welcome to Northkeep**, Seedhero!");
  const room = s.messages.find((m) => m.type === "room");
  expect(room?.muddown).toContain('id="armory"');
  const ready = s.messages.find((m) => m.meta?.ready === true);
  expect(ready?.meta?.inventoryState).toEqual({
    items: [BRASS_KEY],
    equipped: { weapon: null, armor: null, accessory: null },
  });
});

it("state survives a server restart", async () => {
  const hero = ctx.server.seedCharacter({ name: "Restarter" });
  const before = await ctx.server.connect({ as: hero });
  await before.command("go north");
  await before.command("take brass key");
  await before.command("quit");

  await ctx.server.restart();

  const after = await ctx.server.connect({ as: hero });
  const room = after.messages.find((m) => m.type === "room");
  expect(room?.muddown).toContain('id="armory"');
  const ready = after.messages.find((m) => m.meta?.ready === true);
  expect(ready?.meta?.inventoryState).toEqual({
    items: [BRASS_KEY],
    equipped: { weapon: null, armor: null, accessory: null },
  });

  await after.command("drop brass key");
});

it("a second connection for the same character displaces the first", async () => {
  const hero = ctx.server.seedCharacter({ name: "Twice" });
  const first = await ctx.server.connect({ as: hero });
  const second = await ctx.server.connect({ as: hero });

  const notice = await first.waitFor((m) => m.muddown.includes("claimed by another connection"));
  expect(notice.type).toBe("system");
  expect(notice.muddown).toBe(
    ':::system{type="notification" scope="player"}\n' +
      "Your character was claimed by another connection. This session is closing.\n" +
      ":::",
  );

  // The close frame follows the notice; a command resolves with closed: true once it lands.
  const r = await first.command("look");
  expect(r.closed).toBe(true);
  expect(first.closeCode).toBe(4002);

  const alive = await second.command("look");
  expect(alive.closed).toBe(false);
});
