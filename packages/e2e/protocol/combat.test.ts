import { startServer } from "@muddown/harness";
import type { Session } from "@muddown/harness";
import { extractLinks } from "@muddown/parser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_WORLD } from "./helpers.js";

// Combat is one round per `attack` command. Guest names are seeded, so they are
// masked to keep the pinned text readable.
const mask = (s: string): string => s.replace(/Adventurer-\d+/g, "PLAYER");

async function fight(session: Session): Promise<string[]> {
  await session.command("go east");
  const rounds: string[] = [];
  for (;;) {
    const r = await session.command("attack training-dummy");
    const combat = r.replies.filter((m) => m.type === "combat");
    expect(combat).toHaveLength(1);
    rounds.push(mask(combat[0].muddown));
    if (r.replies.some((m) => m.muddown.includes("You defeated"))) return rounds;
    expect(rounds.length).toBeLessThan(50);
  }
}

async function fightOnFreshServer(seed: number): Promise<string[]> {
  const server = await startServer({ worldDir: FIXTURE_WORLD, seed });
  try {
    return await fight(await server.connect());
  } finally {
    await server.stop();
  }
}

it("a seeded fight with the training dummy runs to the dummy's defeat", async () => {
  const server = await startServer({ worldDir: FIXTURE_WORLD, seed: 1 });
  try {
    const s = await server.connect();
    await s.command("go east");

    const rounds: string[] = [];
    let last = await s.command("attack training-dummy");
    for (;;) {
      for (const m of last.replies.filter((x) => x.type === "combat")) {
        expect(m.muddown.startsWith(":::combat{round=")).toBe(true);
        expect(m.muddown.endsWith("\n:::")).toBe(true);
        rounds.push(mask(m.muddown));
      }
      if (last.replies.some((m) => m.muddown.includes("You defeated"))) break;
      if (last.closed) throw new Error("the connection closed before the dummy was defeated");
      if (rounds.length >= 50) throw new Error("the dummy was not defeated within 50 rounds");
      last = await s.command("attack training-dummy");
    }

    expect(rounds).toEqual([
      ':::combat{round=1 initiative="player:PLAYER,npc:training-dummy"}\n## Round 1\n\n**@PLAYER** attacks **Training Dummy**...\n*Roll: 1 + 2 = 3 vs AC 8* — **Miss!**\n\n**Training Dummy** attacks **@PLAYER**...\n*Roll: 11 + 0 = 11 vs AC 10* — **Hit!**\nDamage: 1 → @PLAYER HP: 19/20\n\n@PLAYER HP: 19/20\n\n## Actions\n- [Attack](<cmd:attack training-dummy>)\n- [Flee](cmd:flee)\n:::',
      ':::combat{round=2 initiative="player:PLAYER,npc:training-dummy"}\n## Round 2\n\n**@PLAYER** attacks **Training Dummy**...\n*Roll: 20 + 2 = 22 vs AC 8* — **Hit!**\nDamage: 2 → Training Dummy HP: 4/6\n\n**Training Dummy** attacks **@PLAYER**...\n*Roll: 13 + 0 = 13 vs AC 10* — **Hit!**\nDamage: 1 → @PLAYER HP: 18/20\n\n@PLAYER HP: 18/20\n\n## Actions\n- [Attack](<cmd:attack training-dummy>)\n- [Flee](cmd:flee)\n:::',
      ':::combat{round=3 initiative="player:PLAYER,npc:training-dummy"}\n## Round 3\n\n**@PLAYER** attacks **Training Dummy**...\n*Roll: 9 + 2 = 11 vs AC 8* — **Hit!**\nDamage: 4 → Training Dummy HP: 0/6\n\n**Training Dummy** collapses!\n:::',
    ]);
    expect(extractLinks(rounds[0])).toEqual([
      { displayText: "Attack", scheme: "cmd", target: "attack training-dummy" },
      { displayText: "Flee", scheme: "cmd", target: "flee" },
    ]);

    // The dummy's defeat is reported, and the player ends at 18/20 hp.
    expect(last.text).toContain("You defeated the **Training Dummy**! (+1 XP)");
    const hp = rounds.flatMap((r) => [...r.matchAll(/@PLAYER HP: (\d+)\/20/g)].map((m) => Number(m[1])));
    expect(hp).toEqual([19, 19, 18, 18]);
    expect(Math.min(...hp)).toBeGreaterThan(0);
    expect(rounds[2]).not.toContain("falls unconscious");
  } finally {
    await server.stop();
  }
});

it("the same seed replays the same fight", async () => {
  const first = await fightOnFreshServer(1);
  const second = await fightOnFreshServer(1);
  expect(first).toHaveLength(3);
  expect(second).toEqual(first);
});

// Seeds 1 and 2 give different rolls from round 1 (1 + 2 vs 7 + 2), so seed 2 is enough.
it("a different seed gives a different fight", async () => {
  const one = await fightOnFreshServer(1);
  const two = await fightOnFreshServer(2);
  expect(two).toHaveLength(4);
  expect(two).not.toEqual(one);
  expect(two[0]).not.toBe(one[0]);
});

it("a defeated NPC can no longer be attacked", async () => {
  const server = await startServer({ worldDir: FIXTURE_WORLD, seed: 1 });
  try {
    const s = await server.connect();
    await fight(s);
    const r = await s.command("attack training-dummy");
    expect(r.text).toContain("no one called");
  } finally {
    await server.stop();
  }
});

// Observed: the defeated dummy is removed from the NPC list but `look` still renders
// the room file's static "Present" section, so it stays listed. Setup and teardown sit
// outside `it.fails` so a start, fight or stop failure fails the suite instead of
// satisfying the expected failure.
describe("after the dummy's defeat", () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let lookText: string;

  beforeAll(async () => {
    server = await startServer({ worldDir: FIXTURE_WORLD, seed: 1 });
    const s = await server.connect();
    await fight(s);
    lookText = (await s.command("look")).text;
  });

  afterAll(async () => {
    await server?.stop();
  });

  it.fails("a defeated NPC is gone from the room (#152)", () => {
    expect(lookText).not.toContain("npc:training-dummy");
  });
});

it("attacking something absent is refused", async () => {
  const server = await startServer({ worldDir: FIXTURE_WORLD, seed: 1 });
  try {
    const s = await server.connect();
    const r = await s.command("attack dragon");
    expect(r.replies.map((m) => m.type)).toEqual(["system"]);
    expect(r.text).toBe(':::system{type="notification"}\nThere\'s no one called **dragon** here to attack.\n:::');
  } finally {
    await server.stop();
  }
});
