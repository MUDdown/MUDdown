import { loginScript, startTelnetStub } from "@muddown/harness";
import type { TelnetStub, TelnetStubOptions } from "@muddown/harness";
import { parseGameAddress, TelnetSession } from "@muddown/client";
import type { TerminalMessage } from "@muddown/shared";
import { expect, it } from "vitest";

type CloseInfo = { code: number; reason: string; opened: boolean };

function play(stub: TelnetStub, url: string = stub.url) {
  let text = "";
  const messages: TerminalMessage[] = [];
  const hidden: boolean[] = [];
  let onClosed: (info: CloseInfo) => void = () => {};
  const closed = new Promise<CloseInfo>((resolve) => {
    onClosed = resolve;
  });
  const session = new TelnetSession(
    { url, cols: 80, rows: 24, quietMs: 50 },
    {
      onMessage: (message) => {
        if (message.type !== "terminal") return;
        messages.push(message);
        text += message.meta.terminal.lines.map((line) => line.map((run) => run.text).join("")).join("\n") + "\n";
      },
      onInputHidden: (value) => hidden.push(value),
      onClose: onClosed,
    },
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
          reject(new Error(`timed out; received so far: ${JSON.stringify(text)}; stub problems: ${JSON.stringify(stub.problems())}`));
        }
      }, 10);
    });
  session.connect();
  return { session, until, closed, messages, hidden, text: () => text };
}

async function withStub(
  options: TelnetStubOptions,
  body: (stub: TelnetStub) => Promise<void>,
): Promise<void> {
  const stub = await startTelnetStub(options);
  try {
    await body(stub);
  } finally {
    await stub.stop();
  }
}

it("logs in to the stub game by its text prompts", async () => {
  await withStub({ script: loginScript({ name: "hero", password: "s3cret" }) }, async (stub) => {
    const game = play(stub);
    try {
      await game.until(() => game.text().includes("Choice [1]: "));
      game.session.send("1");
      await game.until(() => game.text().includes("Character name: "));
      game.session.send("hero");
      await game.until(() => game.text().includes("Password: ") && game.hidden.at(-1) === true);
      game.session.send("s3cret");
      await game.until(() => game.text().includes("The Stub Room"));
      await game.until(() => game.messages.at(-1)?.meta.terminal.prompt === true);

      expect(stub.connections()).toBe(1);
      expect(stub.problems()).toEqual([]);
      expect(game.hidden).toEqual([true, false]);

      const runs = game.messages.flatMap((m) => m.meta.terminal.lines.flat());
      expect(runs).toContainEqual({ text: "Welcome", style: { fg: { kind: "palette", index: 2 } } });
      expect(runs).toContainEqual({
        text: "The Stub Room",
        style: { bold: true, fg: { kind: "palette", index: 3 } },
      });

      const last = game.messages.at(-1);
      expect(last?.meta.terminal.prompt).toBe(true);
      expect(last?.meta.terminal.lines).toEqual([[{ text: "> " }]]);
      expect(game.text()).toContain("<script>alert(1)</script> <img src=x onerror=alert(1)> [x](cmd:drop all) :::room ");
      expect(game.messages.every((m) => m.type === "terminal")).toBe(true);
    } finally {
      game.session.dispose();
    }
  });
});

it("connects to an endpoint that selects no subprotocol", async () => {
  await withStub({ script: [{ send: "hello\r\n" }], subprotocol: "none" }, async (stub) => {
    const game = play(stub);
    try {
      await game.until(() => game.text().includes("hello"));
      // The first attempt is rejected for selecting no subprotocol; the session retries without any.
      expect(stub.connections()).toBe(2);
    } finally {
      game.session.dispose();
    }
  });
});

it("reports the close", async () => {
  await withStub({ script: [{ send: "bye" }, { close: 4000 }] }, async (stub) => {
    const game = play(stub);
    try {
      expect(await game.closed).toEqual({ code: 4000, reason: "", opened: true });
      expect(game.text()).toContain("bye");
    } finally {
      game.session.dispose();
    }
  });
});

it("reports a failed close when nothing is listening", async () => {
  const stub = await startTelnetStub({ script: [] });
  const url = stub.url;
  await stub.stop();
  const game = play(stub, url);
  try {
    expect((await game.closed).opened).toBe(false);
  } finally {
    game.session.dispose();
  }
});

it("accepts the stub's address", async () => {
  await withStub({ script: [] }, async (stub) => {
    expect(parseGameAddress(stub.url)).toMatchObject({ ok: true, secure: false });
  });
});
