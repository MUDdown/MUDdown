import { markdownScript, MD_OFF, MD_ON, mdChange, mdOn, startTelnetStub } from "@muddown/harness";
import type { TelnetStub, TelnetStubOptions } from "@muddown/harness";
import { TelnetSession } from "@muddown/client";
import type { SessionMessage } from "@muddown/shared";
import { expect, it } from "vitest";

function play(stub: TelnetStub, markdown: boolean) {
  const messages: SessionMessage[] = [];
  const session = new TelnetSession(
    { url: stub.url, cols: 80, rows: 24, quietMs: 50, markdown },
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

const lineText = (message: SessionMessage | undefined): string =>
  message?.type === "terminal" ? message.meta.terminal.lines.map((line) => line.map((run) => run.text).join("")).join("\n") : "";

it("reports MARKDOWN 1 when asked and emits narrative and update messages", async () => {
  const script = markdownScript([
    { send: mdOn("id=job:mark=busy") + "## Forge\r\n- [ ] heat the steel\r\n" + MD_OFF + "plain\r\n" },
    { wait: 50 },
    { send: mdChange("id=job:check=1:mark=ok") },
  ]);
  await withStub({ script }, async (stub) => {
    const game = play(stub, true);
    try {
      await game.until(() => game.messages.some((m) => m.type === "update"));
      const [narrative, terminal, update] = game.messages;
      expect(narrative).toMatchObject({ type: "narrative", muddown: "## Forge\n- [ ] heat the steel", meta: { mark: "busy" } });
      expect(terminal?.type).toBe("terminal");
      expect(lineText(terminal)).toBe("plain");
      expect(update).toMatchObject({ type: "update", meta: { update: { target: narrative?.id, check: [1], mark: "ok" } } });
      expect(game.messages).toHaveLength(3);
      expect(stub.problems()).toEqual([]);
    } finally {
      game.session.dispose();
    }
  });
});

it("reports MARKDOWN 0 and shows Markdown lines as plain text when the option is off", async () => {
  await withStub({ script: markdownScript([{ send: MD_ON + "# Title\r\n" + MD_OFF }], "0") }, async (stub) => {
    const game = play(stub, false);
    try {
      await game.until(() => game.messages.some((m) => lineText(m).includes("# Title")));
      expect(game.messages.filter((m) => m.type === "narrative")).toEqual([]);
      const shown = game.messages.filter((m) => m.type === "terminal");
      expect(shown).toHaveLength(1);
      expect(lineText(shown[0])).toBe("# Title");
      expect(stub.problems()).toEqual([]);
    } finally {
      game.session.dispose();
    }
  });
});
