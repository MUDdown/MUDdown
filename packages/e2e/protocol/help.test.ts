import { expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer();

it("help lists the commands in a help block", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("help");
  expect(r.replies.map((m) => m.type)).toEqual(["system"]);
  expect(r.text).toMatch(/^:::system\{type="help"\}/);
  expect(r.text).toContain("| Command | Description |");
  expect(r.text).toContain("| [look](help:look) | Look around the current room |");
});

it("help <command> describes one command", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("help look");
  expect(r.replies.map((m) => m.type)).toEqual(["system"]);
  expect(r.text).toMatch(/^:::system\{type="help"\}/);
  expect(r.text).toContain("# Help: look");
});

it("an unknown command is refused with a notification", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("xyzzy");
  expect(r.replies.map((m) => m.type)).toEqual(["system"]);
  expect(r.text).toBe(
    ':::system{type="notification"}\nUnknown command: `xyzzy`. Type `help` for a list of commands.\n:::',
  );
});
