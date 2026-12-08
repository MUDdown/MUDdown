import type { Session } from "@muddown/harness";
import { extractLinks, parseInline } from "@muddown/parser";
import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

function nameOf(s: Session): string {
  const welcome = s.messages.find((m) => m.muddown.includes('type="welcome"'));
  const match = welcome?.muddown.match(/Welcome to Northkeep\*\*, (\S+)!/);
  if (!match) throw new Error("no welcome message with a player name");
  return match[1];
}

it("a second player's arrival is announced to the first", async () => {
  const a = await ctx.server.connect();
  await a.command("go north");
  const b = await ctx.server.connect();
  const bName = nameOf(b);

  const arrival = a.waitFor((m) => m.muddown.includes(bName));
  await b.command("go north");
  const m = await arrival;
  expect(m.type).toBe("narrative");
  expect(m.muddown).toBe(`*${bName} arrives.*`);
});

it("say reaches others in the room and not the next room", async () => {
  const a = await ctx.server.connect();
  const b = await ctx.server.connect();
  const c = await ctx.server.connect();
  // c's ack can reach c before the departure broadcast reaches a; wait for it so it can't land in a's say window.
  const left = a.waitFor((m) => m.muddown === `*${nameOf(c)} heads north.*`);
  await c.command("go north");
  await left;

  const aName = nameOf(a);
  const heard = b.waitFor((m) => m.muddown.includes("hello"));
  const said = await a.command("say hello");
  expect(said.text).toBe(`**${aName}** says: "hello"`);

  const m = await heard;
  expect(m.type).toBe("narrative");
  expect(m.muddown).toBe(`**${aName}** says: "hello"`);

  // c's look ack proves the server processed past a's say.
  await c.command("look");
  expect(c.messages.some((x) => x.muddown.includes("hello"))).toBe(false);
});

it("say reaches others with no live link in it", async () => {
  const a = await ctx.server.connect();
  const b = await ctx.server.connect();
  const heard = b.waitFor((m) => m.muddown.includes("gold"));
  await a.command("say [gold](<cmd:drop all>) https://example.com/x <https://example.com>");
  const m = await heard;
  expect(m.muddown).toContain("gold");
  expect(parseInline(m.muddown).spans.filter((s) => s.link)).toEqual([]);
  expect(extractLinks(m.muddown)).toEqual([]);
});

it("a departure is announced", async () => {
  const a = await ctx.server.connect();
  const b = await ctx.server.connect();
  const bName = nameOf(b);

  const departure = a.waitFor((m) => m.muddown.includes(bName));
  await b.command("go north");
  const m = await departure;
  expect(m.type).toBe("narrative");
  expect(m.muddown).toBe(`*${bName} heads north.*`);
});

it("look lists the other player", async () => {
  const a = await ctx.server.connect();
  const b = await ctx.server.connect();
  const bName = nameOf(b);

  const r = await a.command("look");
  expect(r.replies.map((m) => m.type)).toEqual(["room"]);
  expect(r.replies[0].muddown).toMatch(
    new RegExp(`## Present\\n\\n- \\[@${bName}\\]\\(player:[0-9a-f-]{36}\\) is here\\.\\n:::$`),
  );
});
