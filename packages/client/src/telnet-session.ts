import type { TerminalMessage, TextRun } from "@muddown/shared";
import {
  TelnetClient,
  TELNET_CLIENT_NAME,
  TELNET_CLIENT_VERSION,
  TELNET_TERMINAL_TYPE,
} from "@muddown/telnet";
import type { ClientEvent } from "@muddown/telnet";
import { buildTerminalMessage } from "./terminal-message.js";

export const TELNET_SUBPROTOCOLS = ["telnet.mudstandards.org", "telnet", "binary"] as const;

const MAX_LINES_PER_MESSAGE = 200;

export interface TelnetSessionEvents {
  onOpen?: () => void;
  onMessage?: (message: TerminalMessage) => void;
  onInputHidden?: (hidden: boolean) => void;
  onBell?: () => void;
  onClose?: (info: { code: number; reason: string; opened: boolean }) => void;
}

export interface TelnetSessionOptions {
  url: string;
  cols: number;
  rows: number;
  encoding?: "utf-8" | "latin1";
  quietMs?: number;
  openTimeoutMs?: number;
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/**
 * Carries a telnet byte stream over a binary WebSocket to a game relay and
 * turns what the game sends into terminal messages.
 */
export class TelnetSession {
  private readonly url: string;
  private readonly encoding: "utf-8" | "latin1" | undefined;
  private readonly quietMs: number;
  private readonly openTimeoutMs: number;
  private readonly events: TelnetSessionEvents;
  private cols: number;
  private rows: number;
  private ws: WebSocket | null = null;
  private client: TelnetClient | null = null;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private promptId: string | undefined;
  private inputHidden = false;
  private disposed = false;

  constructor(options: TelnetSessionOptions, events: TelnetSessionEvents = {}) {
    this.url = options.url;
    this.cols = options.cols;
    this.rows = options.rows;
    this.encoding = options.encoding;
    this.quietMs = options.quietMs ?? 250;
    this.openTimeoutMs = options.openTimeoutMs ?? 15_000;
    this.events = events;
  }

  connect(): void {
    if (this.ws) return;
    this.attempt(true);
  }

  /**
   * Send a line of input. Returns false when the connection is not open.
   * Shows any waiting partial line first, so later output cannot replace it.
   */
  send(text: string): boolean {
    if (!this.connected || !this.client) return false;
    this.handle(this.client.sendLine(text));
    this.promptId = undefined;
    return true;
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (this.client) this.handle(this.client.resize(cols, rows));
  }

  dispose(): void {
    this.disposed = true;
    this.clearQuietTimer();
    this.clearOpenTimer();
    this.ws?.close();
    this.ws = null;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private attempt(withSubprotocols: boolean): void {
    if (this.disposed) return;
    const ws = withSubprotocols
      ? new WebSocket(this.url, [...TELNET_SUBPROTOCOLS])
      : new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    this.client = new TelnetClient({
      clientName: TELNET_CLIENT_NAME,
      clientVersion: TELNET_CLIENT_VERSION,
      terminalType: TELNET_TERMINAL_TYPE,
      secure: new URL(this.url).protocol === "wss:",
      cols: this.cols,
      rows: this.rows,
      encoding: this.encoding,
    });
    this.promptId = undefined;
    this.inputHidden = false;
    let opened = false;
    const current = () => !this.disposed && this.ws === ws;

    // A host that accepts TCP but never answers the upgrade would leave the page connecting for minutes.
    const failBeforeOpen = (code: number, reason: string) => {
      this.clearOpenTimer();
      // An endpoint that selects none of the subprotocols gets a second attempt without them.
      if (withSubprotocols) {
        this.attempt(false);
        return;
      }
      this.events.onClose?.({ code, reason, opened: false });
    };
    this.clearOpenTimer();
    this.openTimer = setTimeout(() => {
      this.openTimer = null;
      if (!current()) return;
      this.ws = null;
      ws.close();
      failBeforeOpen(1006, "");
    }, this.openTimeoutMs);

    ws.onopen = () => {
      if (!current()) return;
      opened = true;
      this.clearOpenTimer();
      this.events.onOpen?.();
    };

    ws.onmessage = (event: MessageEvent) => {
      if (!current() || !this.client) return;
      const data: unknown = event.data;
      let chunk: Uint8Array;
      if (typeof data === "string") chunk = new TextEncoder().encode(data);
      else if (data instanceof ArrayBuffer) chunk = new Uint8Array(data);
      else if (ArrayBuffer.isView(data)) chunk = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      else return;
      try {
        this.handle(this.client.receive(chunk));
      } finally {
        this.restartQuietTimer();
      }
    };

    ws.onclose = (event: CloseEvent) => {
      if (!current()) return;
      this.clearOpenTimer();
      if (!opened) {
        failBeforeOpen(event.code, event.reason);
        return;
      }
      this.clearQuietTimer();
      // Nested so input is unmasked and onClose fires even if rendering throws.
      try {
        if (this.client) this.handle(this.client.quiet());
      } finally {
        try {
          if (this.inputHidden) {
            this.inputHidden = false;
            this.events.onInputHidden?.(false);
          }
        } finally {
          this.events.onClose?.({ code: event.code, reason: event.reason, opened });
        }
      }
    };
  }

  private clearOpenTimer(): void {
    if (this.openTimer !== null) {
      clearTimeout(this.openTimer);
      this.openTimer = null;
    }
  }

  private restartQuietTimer(): void {
    this.clearQuietTimer();
    // A prompt with no GA/EOR is shown once the game has been quiet this long.
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null;
      if (this.disposed || !this.client) return;
      this.handle(this.client.quiet());
    }, this.quietMs);
  }

  private clearQuietTimer(): void {
    if (this.quietTimer !== null) {
      clearTimeout(this.quietTimer);
      this.quietTimer = null;
    }
  }

  private handle(events: ClientEvent[]): void {
    let pending: TextRun[][] = [];
    const flush = () => {
      for (let i = 0; i < pending.length; i += MAX_LINES_PER_MESSAGE) {
        this.emit(pending.slice(i, i + MAX_LINES_PER_MESSAGE), {});
      }
      pending = [];
    };

    for (const event of events) {
      if (event.kind === "line") {
        if (event.replaces && this.promptId !== undefined) {
          flush();
          this.emit([event.runs], { replaces: this.promptId });
        } else {
          pending.push(event.runs);
        }
        this.promptId = undefined;
        continue;
      }
      if (event.kind !== "bell" && event.kind !== "osc") flush();
      switch (event.kind) {
        case "prompt": {
          const replaces = event.replaces ? this.promptId : undefined;
          this.promptId = this.emit([event.runs], { prompt: true, replaces });
          break;
        }
        case "send":
          if (this.connected) this.ws?.send(new Uint8Array(event.bytes));
          break;
        case "echo":
          this.inputHidden = event.hidden;
          this.events.onInputHidden?.(event.hidden);
          break;
        case "bell":
          this.events.onBell?.();
          break;
        case "osc":
          // OSC from untrusted output is ignored in this project.
          break;
      }
    }
    flush();
  }

  private emit(lines: TextRun[][], options: { prompt?: true; replaces?: string }): string {
    const id = newId();
    this.events.onMessage?.(
      buildTerminalMessage(lines, { id, timestamp: new Date().toISOString(), ...options }),
    );
    return id;
  }
}
