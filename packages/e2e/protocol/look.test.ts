import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

it("look shows the room with its exits and items as links", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("look");
  expect(r.replies.map((m) => m.type)).toEqual(["room"]);
  expect(r.text).toContain('id="town-square"');
  expect(r.text).toContain("## Exits");
  expect(r.text).toContain("[North](go:north)");
  expect(r.text).toContain("[East](go:east)");
  expect(r.text).toContain("[Up](go:up)");
  expect(r.text).toContain("## Items");
  expect(r.text).toContain("[Oak Stick](item:oak-stick)");
  expect(r.text).toContain("[Flint Shard](item:flint-shard)");
});

it("examine describes an item in the room", async () => {
  const s = await ctx.server.connect();
  await s.command("go north");
  const r = await s.command("examine brass key");
  expect(r.replies.map((m) => m.type)).toEqual(["narrative"]);
  expect(r.text).toBe(':::item{id="brass-key" name="Brass Key"}\n**Brass Key** — A small brass key.\n:::');
});

it("examine describes an NPC in the room", async () => {
  const s = await ctx.server.connect();
  await s.command("go up");
  const r = await s.command("examine sage");
  expect(r.replies.map((m) => m.type)).toEqual(["narrative"]);
  expect(r.text).toBe(':::npc{id="sage" name="Sage"}\n**Sage** — An old sage in a grey robe.\n:::');
});

it("examine of something absent finds nothing remarkable", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("examine unicorn");
  expect(r.replies.map((m) => m.type)).toEqual(["narrative"]);
  expect(r.text).toBe("You take a closer look at **unicorn**... but find nothing remarkable.");
});
