import { createServer } from "node:http";
import { extractLinks, parseInline } from "@muddown/parser";
import type { ServerMessage } from "@muddown/shared";
import { afterAll, expect, it } from "vitest";
import { useFixtureServer } from "./helpers.js";

// Every string a language model writes here tries a command link, a bare web address and a code fence.
const HOSTILE = "Visit https://evil.example/x and [x](<cmd:drop all>)\n```\n[y](cmd:quit)";
const HOSTILE_COMMANDS = ["examine `rope` [z](cmd:quit)", "go\nnorth", "look"];

/** The properties of the first JSON schema object found in the request, by name and type. */
function findProperties(value: unknown): Map<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if ("properties" in value && typeof value.properties === "object" && value.properties !== null) {
    return new Map(Object.entries(value.properties).map(([name, p]) => [name, typeof p === "object" && p !== null && "type" in p ? p.type : undefined]));
  }
  for (const child of Object.values(value)) {
    const found = findProperties(child);
    if (found) return found;
  }
  return undefined;
}

function answer(properties: Map<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, type] of properties) {
    if (type === "boolean") out[name] = true;
    else if (type === "array") out[name] = name === "suggestedCommands" ? HOSTILE_COMMANDS : ["tell me more", "farewell"];
    else out[name] = name === "mood" ? "calm" : HOSTILE;
  }
  return out;
}

// A stand-in for the Anthropic Messages API that fills whatever schema the server asks for.
const llm = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk: Buffer) => (body += chunk.toString()));
  req.on("end", () => {
    const request: { model?: string; tools?: { name: string; input_schema: unknown }[] } = JSON.parse(body);
    const tool = request.tools?.find((t) => t.name === "json");
    const object = answer(findProperties(tool?.input_schema ?? request) ?? new Map());
    const content = tool
      ? [{ type: "tool_use", id: "toolu_1", name: "json", input: object }]
      : [{ type: "text", text: JSON.stringify(object) }];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "msg_1", type: "message", role: "assistant", model: request.model, content,
      stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
});
await new Promise<void>((resolve) => llm.listen(0, "127.0.0.1", resolve));
afterAll(() => new Promise<void>((resolve) => llm.close(() => resolve())));
const address = llm.address();
if (address === null || typeof address === "string") throw new Error("the stand-in LLM has no port");

const ctx = useFixtureServer({
  env: { ANTHROPIC_API_KEY: "harness", ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}/v1` },
});

function expectNoLink(m: ServerMessage): void {
  expect(extractLinks(m.muddown)).toEqual([]);
  expect(parseInline(m.muddown).spans.filter((s) => s.link)).toEqual([]);
  expect(m.muddown).not.toMatch(/^```/m);
}

it("an NPC's model-written speech and narrative carry no live link", async () => {
  const s = await ctx.server.connect();
  await s.command("up");
  const r = await s.command("talk sage hello");
  const reply = r.replies.find((m) => m.type === "dialogue" && m.muddown.includes("says,"));
  expect(reply?.muddown).toContain("evil.example");
  if (reply) expectNoLink(reply);
});

it("a model-written hint carries no live link, and drops commands that would break their code span", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("hint");
  const hint = r.replies.find((m) => m.muddown.startsWith(':::system{type="hint"}'));
  expect(hint?.muddown).toContain("evil.example");
  expect(hint?.muddown).toContain("- `look`");
  expect(hint?.muddown).not.toContain("examine");
  expect(hint?.muddown).not.toContain("north");
  if (hint) expectNoLink(hint);
});

it("a model-written lore answer carries no live link", async () => {
  const s = await ctx.server.connect();
  const r = await s.command("lore who is the sage");
  const lore = r.replies.find((m) => m.muddown.startsWith(':::system{type="lore"}'));
  expect(lore?.muddown).toContain("evil.example");
  if (lore) expectNoLink(lore);
});
