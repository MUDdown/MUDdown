import { describe, it, expect } from "vitest";
import { TelnetClient } from "../src/client.js";
import { EOR, GA, IAC } from "../src/constants.js";
import { loadVectors } from "../../parser/tests/vectors.js";

const utf8 = new TextEncoder();
const options = { clientName: "MUDdown", clientVersion: "0.1.0", terminalType: "XTERM-TRUECOLOR", secure: false, cols: 80, rows: 24, markdown: true };

describe("Markdown Text vectors: messages", () => {
  it.each(loadVectors().map((v) => [v.id, v] as const))("%s", (_id, vector) => {
    const client = new TelnetClient(options);
    const messages: Record<string, unknown>[] = [];
    for (const part of vector.input) {
      const chunk = typeof part === "string" ? utf8.encode(part) : Uint8Array.from([IAC, part.telnet === "GA" ? GA : EOR]);
      for (const event of client.receive(chunk)) {
        if (event.kind === "markdown-open") {
          const message: Record<string, unknown> = {};
          if (event.name !== undefined) message.id = event.name;
          if (event.mark !== undefined) message.mark = event.mark;
          if (event.table?.grid !== undefined) message.grid = event.table.grid;
          if (event.table?.stripes !== undefined) message.stripes = event.table.stripes;
          if (event.table?.rowHeaders) message.rowheaders = 1;
          messages[event.message] = message;
        } else if (event.kind === "markdown-change" && event.mark !== undefined) {
          if (event.mark === "none") delete messages[event.message].mark;
          else messages[event.message].mark = event.mark;
        }
      }
    }
    expect(messages).toEqual(vector.messages);
  });
});
