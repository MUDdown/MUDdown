import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

const EXITS: ReadonlyArray<{ from: string; direction: string; to: string; back: string }> = [
  { from: "town-square", direction: "north", to: "armory", back: "south" },
  { from: "town-square", direction: "east", to: "arena", back: "west" },
  { from: "town-square", direction: "up", to: "parlor", back: "down" },
];

it("go <direction> moves and shows the new room", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("go north");
  expect(r.replies.map((m) => m.type)).toEqual(["room"]);
  expect(r.replies[0].muddown).toContain('id="armory"');
});

it("a bare direction and its short alias both move", async () => {
  const bare = await ctx.server.connect();
  const r1 = await bare.command("north");
  expect(r1.replies.map((m) => m.type)).toEqual(["room"]);
  expect(r1.replies[0].muddown).toContain('id="armory"');

  const short = await ctx.server.connect();
  const r2 = await short.command("n");
  expect(r2.replies.map((m) => m.type)).toEqual(["room"]);
  expect(r2.replies[0].muddown).toContain('id="armory"');
});

it("an exit that does not exist is refused", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("go west");
  expect(r.replies.map((m) => m.type)).toEqual(["system"]);
  expect(r.text).toBe(":::system{type=\"notification\"}\nYou can't go **west** from here.\n:::");

  const look = await s.command("look");
  expect(look.text).toContain('id="town-square"');
});

it("every fixture exit can be walked back", async () => {
  const s = await ctx.server.connect();
  for (const { from, direction, to, back } of EXITS) {
    const out = await s.command(`go ${direction}`);
    expect(out.text, `${from} -> ${direction}`).toContain(`id="${to}"`);
    const home = await s.command(`go ${back}`);
    expect(home.text, `${to} -> ${back}`).toContain(`id="${from}"`);
  }
});
