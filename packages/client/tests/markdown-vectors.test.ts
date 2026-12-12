import { describe, it, expect } from "vitest";
import type { MarkdownLine, SessionMessage } from "@muddown/shared";
import { EOR, GA, IAC, TelnetClient } from "@muddown/telnet";
import { MarkdownTranscript } from "../src/markdown-transcript.js";
import { TelnetMessageBuilder } from "../src/telnet-messages.js";
import { loadVectors, toVectorLine, toVectorPlain } from "../../parser/tests/vectors.js";

const utf8 = new TextEncoder();
const options = { clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: false, cols: 80, rows: 24, markdown: true };

/** A line the page shows: a terminal message's line, or a Markdown line of a message (by its first envelope's id). */
type Shown =
  | { kind: "plain"; terminal: string; record: Record<string, unknown> }
  | { kind: "markdown"; message: string; line: MarkdownLine; task?: number };

describe("Markdown Text vectors: the client end to end", () => {
  it.each(loadVectors().map((v) => [v.id, v] as const))("%s", (_id, vector) => {
    const client = new TelnetClient(options);
    let n = 0;
    const builder = new TelnetMessageBuilder(() => `e${++n}`, () => "T");
    const transcript = new MarkdownTranscript({ links: "none" });
    const shown: Shown[] = [];
    /** Tracker message numbers of messages that have lines, in first-seen order. */
    const order: number[] = [];
    let firsts = 0;
    /** The vector message index of each message, by its first envelope's id. */
    const index = new Map<string, number>();
    const tasks = new Map<string, number>();
    /** The address each link key stands for. */
    const destinations = new Map<string, string>();

    const apply = (message: SessionMessage): void => {
      if (message.type === "terminal") {
        const { lines, prompt, replaces } = message.meta.terminal;
        const records: Shown[] = lines.map((runs) => ({ kind: "plain", terminal: message.id, record: toVectorPlain(runs, destinations) }));
        const at = replaces === undefined ? -1 : shown.findIndex((line) => line.kind === "plain" && line.terminal === replaces);
        if (at < 0) shown.push(...records);
        else {
          const count = shown.filter((line) => line.kind === "plain" && line.terminal === replaces).length;
          shown.splice(at, count, ...records);
        }
        transcript.shown(prompt ? "prompt" : "other");
      } else if (message.type === "update") {
        const change = transcript.change(message);
        if (change === null) return;
        for (const { task, done } of change.tasks) {
          const entry = shown.find((line) => line.kind === "markdown" && line.message === change.message && line.task === task);
          if (entry?.kind === "markdown" && entry.line.kind === "item") entry.line = { ...entry.line, task: done ? "done" : "open" };
        }
      } else {
        const part = transcript.part(message);
        if (part.first) index.set(part.message, order[firsts++]);
        for (const result of part.results) {
          const entries: Shown[] = result.lines.map((line) => {
            if (line.kind !== "item" || line.task === undefined) return { kind: "markdown", message: part.message, line };
            const task = (tasks.get(part.message) ?? 0) + 1;
            tasks.set(part.message, task);
            return { kind: "markdown", message: part.message, line, task };
          });
          if (result.replacesLast) {
            const ofMessage = (line: Shown): boolean => line.kind === "markdown" && line.message === part.message;
            let at = shown.length - 1;
            while (at >= 0 && !ofMessage(shown[at])) at--;
            const first = entries.shift();
            if (at >= 0 && first !== undefined) shown[at] = first;
            else if (first !== undefined) shown.push(first);
          }
          shown.push(...entries);
        }
      }
    };

    for (const input of vector.input) {
      const chunk = typeof input === "string" ? utf8.encode(input) : Uint8Array.from([IAC, input.telnet === "GA" ? GA : EOR]);
      for (const event of client.receive(chunk)) {
        if (event.kind === "link") destinations.set(event.key, event.uri);
        if (event.kind === "markdown-line" && !order.includes(event.message)) order.push(event.message);
        builder.event(event).forEach(apply);
      }
      builder.flush().forEach(apply);
    }

    const lines = shown.map((line) => {
      if (line.kind === "plain") return line.record;
      const message = index.get(line.message);
      if (message === undefined) throw new Error(`no message index for ${line.message}`);
      return toVectorLine(line.line, message, destinations);
    });
    expect(lines).toEqual(vector.lines);
  });
});
