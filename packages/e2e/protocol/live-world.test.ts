import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractLinks } from "@muddown/parser";
import { useServer } from "@muddown/harness/vitest";
import { expect, it } from "vitest";

const ctx = useServer();

const PRODUCTION_WORLD = fileURLToPath(new URL("../../server/world", import.meta.url));
const NON_ROOM_DIRS = new Set(["items", "npcs"]);

const OPPOSITE: Record<string, string> = {
  north: "south",
  south: "north",
  east: "west",
  west: "east",
  up: "down",
  down: "up",
  northeast: "southwest",
  southwest: "northeast",
  northwest: "southeast",
  southeast: "northwest",
};

function countRoomFiles(dir: string): number {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!NON_ROOM_DIRS.has(entry.name)) count += countRoomFiles(`${dir}/${entry.name}`);
    } else if (entry.name.endsWith(".md")) {
      count++;
    }
  }
  return count;
}

// startServer rejects on unexpected boot stderr and afterEach drains later problems, so a clean connect proves it.
it("the production world boots with no stderr", async () => {
  const s = await ctx.server.connect();
  expect(s.messages[1].muddown).toContain('id="town-square"');
});

it(
  "every exit of every room can be walked and walked back",
  async () => {
    const s = await ctx.server.connect();
    const visited = new Set<string>();

    async function move(direction: string): Promise<{ id: string; exits: string[] }> {
      const r = await s.command(`go ${direction}`);
      const rooms = r.replies.filter((m) => m.type === "room");
      expect(rooms, `go ${direction}`).toHaveLength(1);
      return describe(rooms[0].muddown);
    }

    function describe(muddown: string): { id: string; exits: string[] } {
      const id = muddown.match(/:::room\{[^}]*\bid="([^"]+)"/)?.[1];
      if (id === undefined) throw new Error(`room envelope without an id: ${muddown.slice(0, 80)}`);
      const exits = extractLinks(muddown)
        .filter((l) => l.scheme === "go")
        .map((l) => l.target);
      return { id, exits };
    }

    async function explore(room: { id: string; exits: string[] }): Promise<void> {
      visited.add(room.id);
      for (const exit of room.exits) {
        const back = OPPOSITE[exit];
        expect(back, `no opposite known for ${exit} in ${room.id}`).toBeDefined();
        const there = await move(exit);
        if (!visited.has(there.id)) await explore(there);
        const returned = await move(back);
        expect(returned.id, `${room.id} -${exit}-> ${there.id} and back`).toBe(room.id);
      }
    }

    const start = describe(s.messages[1].muddown);
    expect(start.id).toBe("town-square");
    await explore(start);

    expect(visited.size).toBe(countRoomFiles(PRODUCTION_WORLD));
  },
  120_000,
);
