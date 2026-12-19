import { linksScript, MD_OFF, mdOn, OSC8_END, osc8, osc8Open, startTelnetStub } from "@muddown/harness";
import type { StubStep, TelnetStub, TelnetStubOptions } from "@muddown/harness";
import { LINK_FEATURES, TelnetSession } from "@muddown/client";
import type { SessionMessage } from "@muddown/shared";
import { expect, it } from "vitest";

const ALL = Object.fromEntries(LINK_FEATURES.map((name) => [name, name === "OSC_HYPERLINKS_GMCP" ? "0" : "1"] as const));
const NONE = Object.fromEntries(LINK_FEATURES.map((name) => [name, "0"] as const));
const SUPPORTED = LINK_FEATURES.filter((name) => name !== "OSC_HYPERLINKS_GMCP");

function play(stub: TelnetStub, options: { links?: readonly (typeof LINK_FEATURES)[number][]; markdown?: boolean }) {
  const messages: SessionMessage[] = [];
  const session = new TelnetSession(
    { url: stub.url, cols: 80, rows: 24, quietMs: 50, ...options },
    { onMessage: (message) => messages.push(message), onInputHidden: () => {}, onClose: () => {} },
  );
  const until = (predicate: () => boolean): Promise<void> =>
    new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (predicate()) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 3000) {
          clearInterval(timer);
          reject(new Error(`timed out; received: ${JSON.stringify(messages)}; stub problems: ${JSON.stringify(stub.problems())}`));
        }
      }, 10);
    });
  session.connect();
  return { session, until, messages };
}

async function withStub(options: TelnetStubOptions, body: (stub: TelnetStub) => Promise<void>): Promise<void> {
  const stub = await startTelnetStub(options);
  try {
    await body(stub);
  } finally {
    await stub.stop();
  }
}

const terminals = (messages: SessionMessage[]) => messages.flatMap((message) => (message.type === "terminal" ? [message] : []));
const runs = (message: SessionMessage | undefined) => (message?.type === "terminal" ? message.meta.terminal.lines.flat() : []);

it("answers 1 for fourteen names and 0 for OSC_HYPERLINKS_GMCP", async () => {
  expect(Object.values(ALL).filter((value) => value === "1")).toHaveLength(14);
  await withStub({ script: linksScript([{ send: "ready\r\n" }], ALL) }, async (stub) => {
    const game = play(stub, { links: SUPPORTED });
    try {
      await game.until(() => terminals(game.messages).length > 0);
      expect(stub.problems()).toEqual([]);
    } finally {
      game.session.dispose();
    }
  });
});

it("answers 0 for every name when the session has no links", async () => {
  await withStub({ script: linksScript([{ send: "ready\r\n" }], NONE) }, async (stub) => {
    const game = play(stub, {});
    try {
      await game.until(() => terminals(game.messages).length > 0);
      expect(stub.problems()).toEqual([]);
    } finally {
      game.session.dispose();
    }
  });
});

it("gives a link in a terminal message a key and a record, and tells the game when links go off", async () => {
  const body = LINK_FEATURES.map((name) => `\x03${name}\x01\x30`).join("");
  const info = Uint8Array.from([255, 250, 39, 2, ...Buffer.from(body, "latin1"), 255, 240]);
  const script: StubStep[] = linksScript(
    [
      { send: osc8("send:look", "look") + "\r\n" },
      { expect: info, timeout: 3000 },
      { send: osc8("send:look", "again") + "\r\n" },
    ],
    ALL,
  );
  await withStub({ script }, async (stub) => {
    const game = play(stub, { links: SUPPORTED });
    try {
      await game.until(() => terminals(game.messages).length >= 1);
      const first = terminals(game.messages)[0];
      const link = runs(first).find((run) => run.text === "look")?.style?.link;
      expect(link).toBeDefined();
      expect(first?.meta.terminal.links?.[link ?? ""]).toEqual({ action: { kind: "send", command: "look" } });
      game.session.setLinks(false);
      await game.until(() => terminals(game.messages).length >= 2);
      const second = terminals(game.messages)[1];
      expect(runs(second).find((run) => run.text === "again")?.style?.link).toBeUndefined();
      expect(stub.problems()).toEqual([]);
    } finally {
      game.session.dispose();
    }
  });
});

it("gives a Markdown message the presets in force", async () => {
  const script = linksScript(
    [{ send: osc8Open("preset:danger", { s: { c: "red" } }) + OSC8_END + mdOn("") + "[look](<send:look>)\r\n" + MD_OFF }],
    ALL,
  );
  await withStub({ script }, async (stub) => {
    const game = play(stub, { links: SUPPORTED, markdown: true });
    try {
      await game.until(() => game.messages.some((m) => m.type === "narrative"));
      const narrative = game.messages.find((m) => m.type === "narrative");
      expect(narrative?.muddown).toBe("[look](<send:look>)");
      expect(narrative?.meta?.presets).toHaveProperty("danger");
      expect(stub.problems()).toEqual([]);
    } finally {
      game.session.dispose();
    }
  });
});
