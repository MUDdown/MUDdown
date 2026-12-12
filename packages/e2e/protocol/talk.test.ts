import { extractLinks } from "@muddown/parser";
import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

const START =
  ':::dialogue{npc="sage" mood="calm"}\n> **Sage** says, "Greetings, traveller. What would you know?"\n\nThe sage looks up from a book.\n\n## Responses\n- ["Tell me the lore."](<cmd:talk sage lore>)\n- ["Farewell."](<cmd:talk sage farewell>)\n:::';

it("talking to the sage offers its two responses as links", async () => {
  const s = await ctx.server.connect();
  await s.command("up");

  const r = await s.command("talk sage");
  expect(r.replies.map((m) => m.type)).toEqual(["dialogue"]);
  expect(r.replies[0].muddown).toBe(START);
  expect(extractLinks(r.replies[0].muddown)).toEqual([
    { displayText: '"Tell me the lore."', scheme: "cmd", target: "talk sage lore" },
    { displayText: '"Farewell."', scheme: "cmd", target: "talk sage farewell" },
  ]);
});

it("choosing each response reaches lore and farewell", async () => {
  const s = await ctx.server.connect();
  await s.command("up");
  const start = await s.command("talk sage");

  const links = extractLinks(start.replies[0].muddown).filter((l) => l.scheme === "cmd").map((l) => l.target);
  expect(links).toEqual(["talk sage lore", "talk sage farewell"]);

  const lore = await s.command(links[0]);
  expect(lore.replies.map((m) => m.type)).toEqual(["dialogue"]);
  expect(lore.replies[0].muddown).toBe(
    ':::dialogue{npc="sage" mood="wry"}\n> **Sage** says, "This land exists only to be tested."\n\nThe sage smiles faintly.\n\n## Responses\n- ["Thanks."](<cmd:talk sage end>)\n:::',
  );

  const farewell = await s.command(links[1]);
  expect(farewell.replies.map((m) => m.type)).toEqual(["dialogue"]);
  expect(farewell.replies[0].muddown).toBe(
    ':::dialogue{npc="sage" mood="calm"}\n> **Sage** says, "Go well."\n\nThe sage nods.\n\n## Responses\n- ["Goodbye."](<cmd:talk sage end>)\n:::',
  );
});

it("talking to someone absent is refused", async () => {
  const s = await ctx.server.connect();

  // The sage lives in the parlor, so it is absent from the town square.
  for (const who of ["sage", "nobody"]) {
    const r = await s.command(`talk ${who}`);
    expect(r.replies.map((m) => m.type)).toEqual(["system"]);
    expect(r.text).toBe(`:::system{type="notification"}\nThere's no one called **${who}** here to talk to.\n:::`);
  }
});
