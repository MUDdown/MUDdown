import { describe, expect, it } from "vitest";
import { describeAction, honestText, selectionCallback } from "../src/link-text.js";

describe("describeAction", () => {
  it("describes each kind", () => {
    expect(describeAction({ kind: "send", command: "look" })).toBe("Send: look");
    expect(describeAction({ kind: "send", command: "" })).toBe("Send an empty line");
    expect(describeAction({ kind: "prompt", text: "cast fireball" })).toBe("Prompt: cast fireball");
    expect(describeAction({ kind: "web", url: "https://www.example.com" })).toBe("Open browser to: https://www.example.com");
    expect(describeAction({ kind: "mail", url: "mailto:admin%40example.com?subject=Bug" })).toBe("Write an email to: admin@example.com");
    expect(describeAction({ kind: "mail", url: "mailto:a@example.com" })).toBe("Write an email to: a@example.com");
    expect(describeAction({ kind: "local" })).toBe("");
  });
  it("lists every mail recipient", () => {
    expect(describeAction({ kind: "mail", url: "mailto:?to=a@b.c" })).toBe("Write an email to: a@b.c");
    expect(describeAction({ kind: "mail", url: "mailto:a@b.c?bcc=d@e.f" })).toBe("Write an email to: a@b.c; bcc: d@e.f");
    expect(describeAction({ kind: "mail", url: "mailto:a@b.c?TO=x@y.z&cc=c@d.e" })).toBe("Write an email to: a@b.c, x@y.z; cc: c@d.e");
    expect(describeAction({ kind: "mail", url: "mailto:?cc=a@b.c" })).toBe("Write an email; cc: a@b.c");
    expect(describeAction({ kind: "mail", url: "mailto:?Cc=a@b.c&cc=d%40e.f&BCC=g@h.i&bcc=j@k.l" })).toBe("Write an email; cc: a@b.c, d@e.f; bcc: g@h.i, j@k.l");
    expect(describeAction({ kind: "mail", url: "mailto:?to=a%40b.c%E2%80%AE" })).toBe("Write an email to: a@b.c\\u{202E}");
    expect(describeAction({ kind: "mail", url: "mailto:?subject=x" })).toBe("Write an email");
    expect(() => describeAction({ kind: "mail", url: "mailto:?to=%&cc" })).not.toThrow();
  });
  it("shows the target honestly", () => {
    expect(describeAction({ kind: "send", command: "say \u{202E}evil" })).toBe("Send: say \\u{202E}evil");
    expect(describeAction({ kind: "web", url: "https://a\u{202E}b" })).toBe("Open browser to: https://a\\u{202E}b");
    expect(describeAction({ kind: "mail", url: "mailto:a%40b.c\u{202E}" })).toBe("Write an email to: a@b.c\\u{202E}");
  });
});

describe("honestText", () => {
  it("escapes invisible characters in a target", () => {
    expect(honestText("a\u{200B}b\u{202E}c\u{AD}d\u{FEFF}e", "target")).toBe("a\\u{200B}b\\u{202E}c\\u{AD}d\\u{FEFF}e");
    expect(honestText("\u{200D}\u{200C}\u{E0067}", "target")).toBe("\\u{200D}\\u{200C}\\u{E0067}");
  });
  it("keeps joiners and tags in written text", () => {
    const s = "\u{1F468}\u{200D}\u{1F373} می\u{200C}خواهم \u{E0067}";
    expect(honestText(s, "written")).toBe(s);
    expect(honestText("a\u{202E}b\tc", "written")).toBe("a\\u{202E}b\\u{9}c");
    expect(honestText("\u{E0001}", "written")).toBe("\\u{E0001}");
  });
  it("covers the listed ranges", () => {
    for (const c of [0, 0x1f, 0x7f, 0x9f, 0xad, 0x61c, 0x180e, 0x200b, 0x200f, 0x2028, 0x202e, 0x2060, 0x2069, 0xfeff, 0xfff9, 0xfffb, 0xe0000, 0xe007f]) {
      expect(honestText(String.fromCodePoint(c), "target")).toBe(`\\u{${c.toString(16).toUpperCase()}}`);
    }
    for (const c of [0x20, 0x7e, 0xa0, 0x2010, 0x206a, 0xfffc, 0xe0080]) {
      expect(honestText(String.fromCodePoint(c), "target")).toBe(String.fromCodePoint(c));
    }
  });
});

describe("selectionCallback", () => {
  it("adds selected to a command", () => {
    expect(selectionCallback({ kind: "send", command: "stance defensive" }, true)).toEqual({ kind: "send", command: "stance defensive?selected=true" });
    expect(selectionCallback({ kind: "send", command: "stance defensive" }, false)).toEqual({ kind: "send", command: "stance defensive?selected=false" });
    expect(selectionCallback({ kind: "send", command: "react?type=thumbs up" }, true)).toEqual({ kind: "send", command: "react?type=thumbs%20up&selected=true" });
    expect(selectionCallback({ kind: "send", command: "react?selected=false&type=x" }, true)).toEqual({ kind: "send", command: "react?type=x&selected=true" });
    expect(selectionCallback({ kind: "send", command: "react?type=x&selected=a&selected=b&k=v" }, false)).toEqual({ kind: "send", command: "react?type=x&k=v&selected=false" });
  });
  it("does not double-encode", () => {
    expect(selectionCallback({ kind: "send", command: "react?type=thumbs%20up" }, true)).toEqual({ kind: "send", command: "react?type=thumbs%20up&selected=true" });
  });
  it("edits a prompt the same way", () => {
    expect(selectionCallback({ kind: "prompt", text: "vote" }, true)).toEqual({ kind: "prompt", text: "vote?selected=true" });
  });
  it("leaves other kinds alone", () => {
    expect(selectionCallback({ kind: "web", url: "https://example.com" }, true)).toEqual({ kind: "web", url: "https://example.com" });
    expect(selectionCallback({ kind: "mail", url: "mailto:a@b.c" }, true)).toEqual({ kind: "mail", url: "mailto:a@b.c" });
    expect(selectionCallback({ kind: "local" }, true)).toEqual({ kind: "local" });
  });
  it("never throws on a lone surrogate", () => {
    expect(() => selectionCallback({ kind: "send", command: "x?a=\uD800" }, true)).not.toThrow();
    expect(() => selectionCallback({ kind: "send", command: "x?\uDC00=1" }, true)).not.toThrow();
    expect(() => honestText("\uD800", "target")).not.toThrow();
  });
});
