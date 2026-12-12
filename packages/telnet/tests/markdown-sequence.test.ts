import { describe, it, expect } from "vitest";
import { parseMarkdownSequence } from "../src/markdown.js";

describe("parseMarkdownSequence", () => {
  it.each([
    ["1", { kind: "on" }],
    ["0", { kind: "off" }],
    ["0;anything", { kind: "off" }],
    ["1;id=craft7:mark=busy", { kind: "on", name: "craft7", mark: "busy" }],
    ["1;mark=ff8800", { kind: "on", mark: "ff8800" }],
    ["1;mark=none", { kind: "on" }],
    ["1;mark=bogus:future=1", { kind: "on" }],
    ["1;mark=ok:mark=warn", { kind: "on", mark: "warn" }],
    ["1;mark=ok:mark=bogus", { kind: "on", mark: "ok" }],
    ["1;id=bad id:mark=ok", { kind: "on", mark: "ok" }],
    ["1;id=" + "a".repeat(33), { kind: "on" }],
    ["1;grid=rows:grid=cols:grid=bogus:stripes=rows:rowheaders=1", { kind: "on", table: { grid: "cols", stripes: "rows", rowHeaders: true } }],
    ["1;grid=none", { kind: "on", table: { grid: "none" } }],
    ["1;rowheaders=2", { kind: "on" }],
    ["2;id=a:mark=none", { kind: "change", name: "a", mark: "none" }],
    ["2;id=a:check=2:mark=ok", { kind: "change", name: "a", mark: "ok", check: 2 }],
    ["2;id=a:check=1:uncheck=3", { kind: "change", name: "a", check: 1, uncheck: 3 }],
    ["2;id=a:check=1:uncheck=1", { kind: "change", name: "a" }],
    ["2;id=a:check=0", { kind: "change", name: "a" }],
    ["2;id=a:check=10000", { kind: "change", name: "a" }],
    ["2;id=a:check=+1", { kind: "change", name: "a" }],
    ["2;id=a:grid=all", { kind: "change", name: "a" }],
  ])("reads %j", (data, expected) => expect(parseMarkdownSequence(data)).toEqual(expected));

  it.each(["", "9;x=y", "2;mark=ok", "2", "1x", "1;" + "a=b:".repeat(70)])("ignores %j", (data) => expect(parseMarkdownSequence(data)).toBeNull());

  it("reads data of 250 characters and ignores 251", () => {
    expect(parseMarkdownSequence("1;note=" + "a".repeat(235) + ":mark=ok")).toEqual({ kind: "on", mark: "ok" }); // 250
    expect(parseMarkdownSequence("1;note=" + "a".repeat(236) + ":mark=ok")).toBeNull();
  });
});
