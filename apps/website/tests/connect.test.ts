import { describe, it, expect } from "vitest";
import { CONNECT_LINK_FEATURES, addressProblemText, closeNotice, gameIdFromHash, terminalSize } from "../src/lib/connect.js";
import { TELNET_GAMES } from "../src/data/telnet-games.js";
import { LINK_FEATURES, parseGameAddress } from "@muddown/client";

describe("gameIdFromHash", () => {
  it.each([["#game=stickmud", "stickmud"], ["#game=a-1", "a-1"], ["", undefined], ["#other=x", undefined],
    ["#game=", undefined], ["#game=Bad_Id", undefined], ["#game=wss://evil.example", undefined], [`#game=${"a".repeat(41)}`, undefined],
    ["#game=a&x=1", undefined],
  ])("%s", (hash, id) => expect(gameIdFromHash(hash)).toBe(id));
});
describe("CONNECT_LINK_FEATURES", () => {
  it("is every link feature but gmcp: links", () => {
    expect(CONNECT_LINK_FEATURES).toEqual(LINK_FEATURES.filter((name) => name !== "OSC_HYPERLINKS_GMCP"));
    expect(CONNECT_LINK_FEATURES).toHaveLength(14);
  });
});
describe("terminalSize", () => {
  it("divides and floors", () => expect(terminalSize(805, 410, 8, 20)).toEqual({ cols: 100, rows: 20 }));
  it("never goes below 20 by 10", () => expect(terminalSize(40, 40, 8, 20)).toEqual({ cols: 20, rows: 10 }));
  it("falls back to 80 by 24 when it cannot measure", () => expect(terminalSize(800, 400, 0, Number.NaN)).toEqual({ cols: 80, rows: 24 }));
  it.each([[Number.NaN, 400], [800, Number.NaN], [Infinity, 400], [800, Infinity]])(
    "falls back to 80 by 24 when the box is %s by %s",
    (w, h) => expect(terminalSize(w, h, 8, 20)).toEqual({ cols: 80, rows: 24 }),
  );
});
describe("closeNotice", () => {
  it("says it could not connect", () => expect(closeNotice("example.com", { code: 1006, reason: "", opened: false })).toBe("Could not connect to example.com."));
  it("says it disconnected", () => expect(closeNotice("example.com", { code: 1000, reason: "", opened: true })).toBe("Disconnected from example.com."));
  it("quotes the game's reason, cut to 120 characters", () => {
    expect(closeNotice("h", { code: 1011, reason: "x".repeat(200), opened: true })).toBe(`Disconnected from h. The game said: "${"x".repeat(120)}"`);
  });
  it("quotes a short reason in full", () => {
    expect(closeNotice("h", { code: 1000, reason: "bye", opened: true })).toBe('Disconnected from h. The game said: "bye"');
  });
});
describe("addressProblemText", () => {
  it("tells the player to use wss://", () => expect(addressProblemText("scheme")).toBe("Use a wss:// address."));
  it("has a sentence for every reason", () => {
    for (const r of ["empty", "not-a-url", "scheme", "insecure", "credentials"] as const) expect(addressProblemText(r)).toMatch(/\.$/);
  });
});
describe("TELNET_GAMES", () => {
  it("has unique ids and secure, valid addresses", () => {
    expect(new Set(TELNET_GAMES.map((g) => g.id)).size).toBe(TELNET_GAMES.length);
    for (const g of TELNET_GAMES) {
      expect(gameIdFromHash(`#game=${g.id}`)).toBe(g.id);
      expect(parseGameAddress(g.url)).toMatchObject({ ok: true, secure: true });
    }
  });
});
