import { expect, it } from "vitest";
import { useServer } from "../src/vitest.js";

const ctx = useServer();

async function playersWithin(deadline: number): Promise<number> {
  let players = -1;
  const end = Date.now() + deadline;
  do {
    const res = await fetch(`${ctx.server.httpUrl}/health`);
    const body: unknown = await res.json();
    if (typeof body !== "object" || body === null || !("players" in body) || typeof body.players !== "number") {
      throw new Error(`/health returned an unexpected body: ${JSON.stringify(body)}`);
    }
    players = body.players;
    if (players === 0) return 0;
    await new Promise((r) => setImmediate(r));
  } while (Date.now() < end);
  return players;
}

it("gives each file a running server", async () => {
  const s = await ctx.server.connect();
  expect((await s.command("look")).replies[0]?.type).toBe("room");
});

it("closed the previous test's sessions", async () => {
  expect(await playersWithin(2000)).toBe(0);
});
