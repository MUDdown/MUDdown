import WebSocket from "ws";
import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

it("/health reports ok and counts a connected session", async () => {
  const idle = await fetch(`${ctx.server.httpUrl}/health`);
  expect(idle.status).toBe(200);
  expect(await idle.json()).toEqual({ status: "ok", players: 0 });

  await ctx.server.connect();
  const busy = await fetch(`${ctx.server.httpUrl}/health`);
  expect(await busy.json()).toEqual({ status: "ok", players: 1 });
});

it("/stats returns the fixture world's counts", async () => {
  const res = await fetch(`${ctx.server.httpUrl}/stats`);
  expect(res.status).toBe(200);
  const body: Record<string, unknown> = await res.json();

  // players and uptime vary run to run; pin their presence and type, not their values.
  expect(Object.keys(body).sort()).toEqual(
    ["areas", "classes", "helpfiles", "levels", "mobiles", "objects", "players", "rooms", "uptime"],
  );
  expect(typeof body.players).toBe("number");
  expect(typeof body.uptime).toBe("number");
  const { players: _players, uptime: _uptime, ...stable } = body;
  expect(stable).toEqual({
    areas: 1,
    classes: 4,
    helpfiles: 19,
    levels: 0,
    mobiles: 2,
    objects: 6,
    rooms: 4,
  });
});

it("an unknown path is a 404", async () => {
  const res = await fetch(`${ctx.server.httpUrl}/nope`);
  expect(res.status).toBe(404);
  expect(await res.text()).toBe("Not Found");
});

it("a /feed connection is closed with 1003 when it sends a frame", async () => {
  const logged = ctx.server.expectError(/\[feed\] read-only violation/);
  const ws = new WebSocket(`${ctx.server.wsUrl}/feed`);
  try {
    const closed = new Promise<number>((resolve, reject) => {
      ws.on("close", (code) => resolve(code));
      ws.on("error", reject);
    });
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    ws.send("hello");
    expect(await closed).toBe(1003);
    await logged;
  } finally {
    ws.terminate();
  }
});
