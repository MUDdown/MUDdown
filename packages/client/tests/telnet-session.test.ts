import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SessionMessage, TerminalMessage } from "@muddown/shared";
import { DO, GA, IAC, SB, SE, WILL } from "@muddown/telnet";
import { TelnetSession } from "../src/telnet-session.js";

/** Mock WebSocket that stays connecting until a test calls `open()`. */
class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static readonly instances: MockWebSocket[] = [];

  url: string;
  protocols: string | string[] | undefined;
  binaryType = "blob";
  readyState = MockWebSocket.CONNECTING;
  onopen: ((ev: { type: string }) => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer | string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: { type: string }) => void) | null = null;
  sent: Uint8Array[] = [];

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    MockWebSocket.instances.push(this);
  }

  send(data: Uint8Array) { this.sent.push(data); }
  close() { this.readyState = MockWebSocket.CLOSING; }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({ type: "open" });
  }
  message(data: ArrayBuffer | string) {
    this.onmessage?.({ data });
  }
  closeFrom(code: number, reason: string) {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
  /** An error alone, as Node 22 reports a connection that fails before it opens. */
  errorFrom() {
    this.onerror?.({ type: "error" });
  }
}

const instances = MockWebSocket.instances;

const frame = (...parts: (number | string)[]): ArrayBuffer =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "number" ? [p] : [...p].map((c) => c.charCodeAt(0))))).buffer;

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function setup() {
  const handlers = {
    onOpen: vi.fn(),
    onMessage: vi.fn<(message: TerminalMessage) => void>(),
    onInputHidden: vi.fn<(hidden: boolean) => void>(),
    onBell: vi.fn(),
    onClose: vi.fn<(info: { code: number; reason: string; opened: boolean }) => void>(),
  };
  const session = new TelnetSession({ url: "wss://example.com:4000", cols: 80, rows: 24 }, handlers);
  session.connect();
  const messages = () => handlers.onMessage.mock.calls.map(([m]) => m);
  return { session, handlers, messages };
}

describe("TelnetSession", () => {
  beforeEach(() => {
    instances.length = 0;
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("offers the three subprotocols and asks for binary frames", () => {
    setup();
    expect(instances[0].protocols).toEqual(["telnet.mudstandards.org", "telnet", "binary"]);
    expect(instances[0].binaryType).toBe("arraybuffer");
  });

  it("retries once with no subprotocol when the first attempt never opens", () => {
    const { handlers } = setup();
    instances[0].closeFrom(1006, "");
    expect(instances).toHaveLength(2);
    expect(instances[1].protocols).toBeUndefined();
    expect(handlers.onClose).not.toHaveBeenCalled();
    instances[1].open();
    expect(handlers.onOpen).toHaveBeenCalledOnce();
  });

  it("reports one close when neither attempt opens", () => {
    const { handlers } = setup();
    instances[0].closeFrom(1006, "");
    instances[1].closeFrom(1006, "");
    expect(handlers.onClose).toHaveBeenCalledOnce();
    expect(handlers.onClose).toHaveBeenCalledWith({ code: 1006, reason: "", opened: false });
    expect(instances).toHaveLength(2);
  });

  it("retries once with no subprotocol when the first attempt only errors", () => {
    const { handlers } = setup();
    instances[0].errorFrom();
    expect(instances).toHaveLength(2);
    expect(instances[1].protocols).toBeUndefined();
    expect(handlers.onClose).not.toHaveBeenCalled();
    instances[1].open();
    expect(handlers.onOpen).toHaveBeenCalledOnce();
  });

  it("reports one close when the retry only errors", () => {
    const { handlers } = setup();
    instances[0].errorFrom();
    instances[1].errorFrom();
    expect(handlers.onClose).toHaveBeenCalledOnce();
    expect(handlers.onClose).toHaveBeenCalledWith({ code: 1006, reason: "", opened: false });
    expect(instances).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    expect(handlers.onClose).toHaveBeenCalledOnce();
  });

  it("retries once and reports one close when each attempt errors and then closes", () => {
    const { handlers } = setup();
    instances[0].errorFrom();
    instances[0].closeFrom(1006, "");
    expect(instances).toHaveLength(2);
    instances[1].errorFrom();
    instances[1].closeFrom(1006, "");
    expect(instances).toHaveLength(2);
    expect(handlers.onClose).toHaveBeenCalledOnce();
    expect(handlers.onClose).toHaveBeenCalledWith({ code: 1006, reason: "", opened: false });
  });

  it("waits for the close after an error on a connection that opened", () => {
    const { handlers } = setup();
    instances[0].open();
    instances[0].errorFrom();
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(instances).toHaveLength(1);
    instances[0].closeFrom(1006, "");
    expect(handlers.onClose).toHaveBeenCalledOnce();
    expect(handlers.onClose).toHaveBeenCalledWith({ code: 1006, reason: "", opened: true });
  });

  it("does not retry after a connection that opened", () => {
    const { handlers } = setup();
    instances[0].open();
    instances[0].closeFrom(1000, "bye");
    expect(instances).toHaveLength(1);
    expect(handlers.onClose).toHaveBeenCalledWith({ code: 1000, reason: "bye", opened: true });
  });

  it("groups the lines of one frame into one message", () => {
    const { handlers, messages } = setup();
    instances[0].open();
    instances[0].message(frame("a\r\nb\r\n"));
    expect(handlers.onMessage).toHaveBeenCalledOnce();
    const [message] = messages();
    expect(message.meta.terminal.lines).toEqual([[{ text: "a" }], [{ text: "b" }]]);
    expect(message.type).toBe("terminal");
    expect(message.muddown).toBe("```\na\nb\n```");
  });

  it("splits more than 200 lines", () => {
    const { messages } = setup();
    instances[0].open();
    instances[0].message(frame(Array.from({ length: 450 }, (_, i) => `line ${i}\r\n`).join("")));
    expect(messages().map((m) => m.meta.terminal.lines.length)).toEqual([200, 200, 50]);
  });

  it("emits a waiting prompt as its own message after the quiet period", () => {
    const { handlers, messages } = setup();
    instances[0].open();
    instances[0].message(frame("a\r\nChoice [1]: "));
    expect(handlers.onMessage).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(249);
    expect(handlers.onMessage).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(handlers.onMessage).toHaveBeenCalledTimes(2);
    const prompt = messages()[1];
    expect(prompt.meta.terminal.lines).toEqual([[{ text: "Choice [1]: " }]]);
    expect(prompt.meta.terminal.prompt).toBe(true);
  });

  it("links a completed line to the prompt it replaces", () => {
    const { handlers, messages } = setup();
    instances[0].open();
    instances[0].message(frame("a\r\nChoice [1]: "));
    vi.advanceTimersByTime(250);
    const prompt = messages()[1];
    instances[0].message(frame("more\r\n"));
    expect(handlers.onMessage).toHaveBeenCalledTimes(3);
    const completed = messages()[2];
    expect(completed.meta.terminal.replaces).toBe(prompt.id);
    expect(completed.meta.terminal.lines).toEqual([[{ text: "Choice [1]: more" }]]);
  });

  it("does not link output that follows sent input", () => {
    const { session, handlers, messages } = setup();
    instances[0].open();
    instances[0].message(frame("a\r\nChoice [1]: "));
    vi.advanceTimersByTime(250);
    expect(handlers.onMessage).toHaveBeenCalledTimes(2);
    session.send("1");
    instances[0].message(frame("ok\r\n"));
    expect(handlers.onMessage).toHaveBeenCalledTimes(3);
    const after = messages()[2];
    expect(after.meta.terminal.lines).toEqual([[{ text: "ok" }]]);
    expect(after.meta.terminal.replaces).toBeUndefined();
  });

  it("writes negotiation replies and input to the socket", () => {
    const { session } = setup();
    instances[0].open();
    instances[0].message(frame(IAC, DO, 24));
    expect([...instances[0].sent[0]]).toEqual([255, 251, 24]);
    expect(session.send("look")).toBe(true);
    expect(text(instances[0].sent[1])).toBe("look\r\n");
  });

  it("accepts a text frame", () => {
    const { messages } = setup();
    instances[0].open();
    instances[0].message("hi\r\n");
    expect(messages()).toHaveLength(1);
    expect(messages()[0].meta.terminal.lines).toEqual([[{ text: "hi" }]]);
  });

  it("reports hidden input, and visible again when the connection drops while hidden", () => {
    const { handlers } = setup();
    instances[0].open();
    instances[0].message(frame(IAC, WILL, 1));
    expect(handlers.onInputHidden).toHaveBeenCalledWith(true);
    instances[0].closeFrom(1006, "");
    expect(handlers.onInputHidden).toHaveBeenLastCalledWith(false);
    expect(handlers.onInputHidden.mock.invocationCallOrder[1]).toBeLessThan(
      handlers.onClose.mock.invocationCallOrder[0],
    );
  });

  it("sends the window size on resize once NAWS is agreed", () => {
    const { session } = setup();
    instances[0].open();
    instances[0].message(frame(IAC, DO, 31));
    session.resize(100, 40);
    const sent = instances[0].sent;
    expect([...sent[sent.length - 1]]).toEqual([255, 250, 31, 0, 100, 0, 40, 255, 240]);
  });

  it("returns false from send when not open", () => {
    const { session } = setup();
    expect(session.send("x")).toBe(false);
    expect(instances[0].sent).toHaveLength(0);
  });

  it("shows text still waiting when input is sent", () => {
    const { session, handlers, messages } = setup();
    instances[0].open();
    instances[0].message(frame("Name: "));
    session.send("hero");
    expect(handlers.onMessage).toHaveBeenCalledOnce();
    expect(messages()[0].meta.terminal.prompt).toBe(true);
    expect(messages()[0].meta.terminal.lines).toEqual([[{ text: "Name: " }]]);
    expect(text(instances[0].sent[instances[0].sent.length - 1])).toBe("hero\r\n");
    vi.advanceTimersByTime(250);
    expect(handlers.onMessage).toHaveBeenCalledOnce();
  });

  it("shows a last unterminated line when the connection closes", () => {
    const { handlers, messages } = setup();
    instances[0].open();
    instances[0].message(frame("Goodbye."));
    instances[0].closeFrom(1000, "");
    expect(handlers.onMessage).toHaveBeenCalledOnce();
    expect(messages()[0].meta.terminal.prompt).toBe(true);
    expect(messages()[0].meta.terminal.lines).toEqual([[{ text: "Goodbye." }]]);
    expect(handlers.onMessage.mock.invocationCallOrder[0]).toBeLessThan(
      handlers.onClose.mock.invocationCallOrder[0],
    );
  });

  it("still reports visible input and the close when showing the last line throws", () => {
    const { handlers } = setup();
    instances[0].open();
    instances[0].message(frame(IAC, WILL, 1, "Password: "));
    handlers.onMessage.mockImplementation(() => {
      throw new Error("render failed");
    });
    expect(() => instances[0].closeFrom(1000, "")).toThrow("render failed");
    expect(handlers.onInputHidden).toHaveBeenLastCalledWith(false);
    expect(handlers.onClose).toHaveBeenCalledWith({ code: 1000, reason: "", opened: true });
  });

  it("still shows a waiting prompt after handling a frame throws", () => {
    const { handlers, messages } = setup();
    instances[0].open();
    handlers.onMessage.mockImplementationOnce(() => {
      throw new Error("render failed");
    });
    expect(() => instances[0].message(frame("a\r\nName: "))).toThrow("render failed");
    vi.advanceTimersByTime(250);
    expect(handlers.onMessage).toHaveBeenCalledTimes(2);
    expect(messages()[1].meta.terminal.prompt).toBe(true);
    expect(messages()[1].meta.terminal.lines).toEqual([[{ text: "Name: " }]]);
  });

  it("finishes a frame when showing its lines throws, then rethrows", () => {
    const { handlers } = setup();
    instances[0].open();
    handlers.onMessage.mockImplementationOnce(() => {
      throw new Error("render failed");
    });
    expect(() => instances[0].message(frame("hello\r\n", IAC, WILL, 1))).toThrow("render failed");
    expect(instances[0].sent.map((b) => [...b])).toEqual([[IAC, DO, 1]]);
    expect(handlers.onInputHidden).toHaveBeenCalledWith(true);
  });

  it("gives up on an opening handshake that never finishes, retrying once without subprotocols", () => {
    const { handlers } = setup();
    vi.advanceTimersByTime(14_999);
    expect(instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(instances).toHaveLength(2);
    expect(instances[1].protocols).toBeUndefined();
    expect(handlers.onClose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    expect(handlers.onClose).toHaveBeenCalledOnce();
    expect(handlers.onClose).toHaveBeenCalledWith({ code: 1006, reason: "", opened: false });
    vi.advanceTimersByTime(60_000);
    expect(instances).toHaveLength(2);
    expect(handlers.onClose).toHaveBeenCalledOnce();
  });

  it("does not time out a connection that opened", () => {
    const { handlers } = setup();
    instances[0].open();
    vi.advanceTimersByTime(60_000);
    expect(instances).toHaveLength(1);
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it("keeps a frame's lines together when each carries an OSC", () => {
    const { messages } = setup();
    instances[0].open();
    instances[0].message(frame("\x1b]8;;x\x1b\\one\r\n\x1b]8;;x\x1b\\two\r\n\x1b]8;;x\x1b\\three\r\n"));
    expect(messages()).toHaveLength(1);
    expect(messages()[0].meta.terminal.lines).toHaveLength(3);
  });

  it("keeps a frame's lines together across a bell", () => {
    const { handlers, messages } = setup();
    instances[0].open();
    instances[0].message(frame("one\r\n\x07two\r\n"));
    expect(messages()).toHaveLength(1);
    expect(messages()[0].meta.terminal.lines).toHaveLength(2);
    expect(handlers.onBell).toHaveBeenCalledOnce();
  });

  it("opens one socket when connect is called twice", () => {
    const { session } = setup();
    session.connect();
    expect(instances).toHaveLength(1);
  });

  it("accepts a byte-view frame", () => {
    const { messages } = setup();
    instances[0].open();
    instances[0].onmessage?.({ data: new Uint8Array(frame("hi\r\n")) as unknown as ArrayBuffer });
    expect(messages()).toHaveLength(1);
    expect(messages()[0].meta.terminal.lines).toEqual([[{ text: "hi" }]]);
  });

  it.each([
    ["WSS://example.com/", 2829],
    ["ws://localhost:4000/", 781],
  ])("reports MTTS for %s", (url, mtts) => {
    const handlers = { onOpen: vi.fn() };
    const session = new TelnetSession({ url, cols: 80, rows: 24 }, handlers);
    session.connect();
    instances[0].open();
    instances[0].message(frame(IAC, DO, 24));
    for (let i = 0; i < 3; i++) instances[0].message(frame(IAC, 250, 24, 1, IAC, 240));
    const sent = instances[0].sent.map(text).join("|");
    expect(sent).toContain(`MTTS ${mtts}`);
  });

  it("replaces a prompt with a prompt, then a line, in a chain", () => {
    const { messages } = setup();
    instances[0].open();
    instances[0].message(frame("Loading"));
    vi.advanceTimersByTime(250);
    const a = messages()[0];
    instances[0].message(frame("... done"));
    vi.advanceTimersByTime(250);
    const b = messages()[1];
    expect(b.meta.terminal.replaces).toBe(a.id);
    expect(b.meta.terminal.lines).toEqual([[{ text: "Loading... done" }]]);
    instances[0].message(frame("\r\n"));
    expect(messages()[2].meta.terminal.replaces).toBe(b.id);
  });

  it("restarts the quiet timer on every frame", () => {
    const { handlers, messages } = setup();
    instances[0].open();
    instances[0].message(frame("Na"));
    vi.advanceTimersByTime(200);
    instances[0].message(frame("me: "));
    vi.advanceTimersByTime(200);
    expect(handlers.onMessage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(handlers.onMessage).toHaveBeenCalledOnce();
    expect(messages()[0].meta.terminal.lines).toEqual([[{ text: "Name: " }]]);
    expect(messages()[0].meta.terminal.replaces).toBeUndefined();
  });

  it("still reports the close when the visible-input handler throws", () => {
    const { handlers } = setup();
    instances[0].open();
    instances[0].message(frame(IAC, WILL, 1));
    handlers.onInputHidden.mockImplementation(() => {
      throw new Error("handler failed");
    });
    expect(() => instances[0].closeFrom(1006, "")).toThrow("handler failed");
    expect(handlers.onClose).toHaveBeenCalledWith({ code: 1006, reason: "", opened: true });
  });

  it("encodes input with the chosen encoding", () => {
    const session = new TelnetSession({ url: "wss://example.com", cols: 80, rows: 24, encoding: "latin1" });
    session.connect();
    instances[0].open();
    session.send("café");
    const sent = instances[0].sent;
    expect([...sent[sent.length - 1]]).toEqual([0x63, 0x61, 0x66, 0xe9, 13, 10]);
  });

  it("turns a game's Markdown into narrative messages when the option is on", () => {
    const onMessage = vi.fn<(message: SessionMessage) => void>();
    const session = new TelnetSession({ url: "wss://example.com", cols: 80, rows: 24, markdown: true }, { onMessage });
    session.connect();
    instances[0].open();
    instances[0].message(frame("\x1b]67;1;mark=ok\x1b\\# T\r\n\x1b]67;0\x1b\\plain\r\n"));
    const shown = onMessage.mock.calls.map(([m]) => m);
    expect(shown.map((m) => m.type)).toEqual(["narrative", "terminal"]);
    expect(shown[0]).toMatchObject({ muddown: "# T", meta: { mark: "ok" } });
  });

  it("shows a game's Markdown as terminal text when the option is left off", () => {
    const { messages } = setup();
    instances[0].open();
    instances[0].message(frame("\x1b]67;1\x1b\\# T\r\n"));
    expect(messages().map((m) => m.type)).toEqual(["terminal"]);
    expect(messages()[0].meta.terminal.lines).toEqual([[{ text: "# T" }]]);
  });

  it("is silent after dispose", () => {
    const { session, handlers } = setup();
    instances[0].open();
    instances[0].message(frame("partial"));
    session.dispose();
    vi.advanceTimersByTime(1000);
    expect(handlers.onMessage).not.toHaveBeenCalled();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it("passes links to the client, sends INFO when they go off, and reports the end of a prompt", () => {
    const onPromptEnd = vi.fn();
    const session = new TelnetSession(
      { url: "wss://example.com:4000", cols: 80, rows: 24, links: ["OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND"] },
      { onPromptEnd },
    );
    session.connect();
    instances[0].open();
    instances[0].message(frame(IAC, DO, 39));
    instances[0].message(frame(IAC, SB, 39, 1, 3, "OSC_HYPERLINKS", IAC, SE));
    const before = instances[0].sent.length;
    session.setLinks(false);
    expect(instances[0].sent.slice(before).map((b) => [...b])).toEqual([
      [...new Uint8Array(frame(IAC, SB, 39, 2, 3, "OSC_HYPERLINKS", 1, "0", IAC, SE))],
    ]);
    instances[0].message(frame("HP> ", IAC, GA));
    expect(onPromptEnd).toHaveBeenCalledOnce();
    instances[0].message(frame(IAC, GA));
    expect(onPromptEnd).toHaveBeenCalledTimes(2);
  });

  describe("delivers a message before the end of the prompt that follows it", () => {
    function linkSession() {
      const order: string[] = [];
      const shown: SessionMessage[] = [];
      const session = new TelnetSession(
        { url: "wss://example.com:4000", cols: 80, rows: 24, links: ["OSC_HYPERLINKS", "OSC_HYPERLINKS_SEND"] },
        {
          onMessage: (message) => {
            order.push("message");
            shown.push(message);
          },
          onPromptEnd: () => order.push("prompt-end"),
        },
      );
      session.connect();
      instances[0].open();
      instances[0].message(frame(IAC, DO, 39));
      instances[0].message(frame(IAC, SB, 39, 1, 3, "OSC_HYPERLINKS", IAC, SE));
      return { order, shown };
    }
    const LINE = "\x1b]8;;send:look\x1b\\hint-link\x1b]8;;\x1b\\\r\n";

    it("a line with a link, then GA with no prompt text", () => {
      const { order, shown } = linkSession();
      instances[0].message(frame(LINE, IAC, GA));
      expect(order).toEqual(["message", "prompt-end"]);
      expect(shown[0].type === "terminal" && shown[0].meta.terminal.links).toBeTruthy();
    });

    it("a line with a link, prompt text, then GA", () => {
      const { order, shown } = linkSession();
      instances[0].message(frame(LINE, "HP> ", IAC, GA));
      expect(order).toEqual(["message", "message", "prompt-end"]);
      expect(shown[0].type === "terminal" && shown[0].meta.terminal.links).toBeTruthy();
    });
  });
});
