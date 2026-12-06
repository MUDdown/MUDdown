import { describe, it, expect } from "vitest";
import { TolerantDecoder, encodeLine } from "../src/decoder.js";

const u8 = (...b: number[]) => Uint8Array.from(b);
const all = (...chunks: Uint8Array[]) => { const d = new TolerantDecoder(); return chunks.map((c) => d.decode(c)).join(""); };

describe("TolerantDecoder", () => {
  it("decodes UTF-8", () => expect(all(u8(0x63, 0x61, 0x66, 0xc3, 0xa9))).toBe("café"));
  it("reads an invalid byte as Latin-1", () => expect(all(u8(0x63, 0x61, 0x66, 0xe9, 0x21))).toBe("café!"));
  it("reads a lead byte without its continuation as Latin-1", () => expect(all(u8(0xc3, 0x41))).toBe("ÃA"));
  it("reads an overlong form as Latin-1", () => expect(all(u8(0xc0, 0x80))).toBe("À\u0080"));
  it("joins a character split across chunks", () => {
    const emoji = u8(0xf0, 0x9f, 0x98, 0x80);
    for (let i = 1; i < 4; i++) expect(all(emoji.subarray(0, i), emoji.subarray(i)), `cut at ${i}`).toBe("😀");
  });
  it("releases held bytes as Latin-1 when the next chunk does not continue them", () => {
    expect(all(u8(0xc3), u8(0x41))).toBe("ÃA");
  });
  it("decodes every byte as itself in latin1 mode", () => {
    const d = new TolerantDecoder();
    d.setEncoding("latin1");
    expect(d.decode(u8(0xc3, 0xa9))).toBe("Ã©");
  });
  it("reads a stray continuation byte as Latin-1", () => expect(all(u8(0x80, 0x41))).toBe("\u0080A"));
  it("reads E0 followed by 80-9F (overlong) as Latin-1", () => expect(all(u8(0xe0, 0x9f, 0x80))).toBe("à\u009f\u0080"));
  it("reads F0 followed by 80-8F (overlong) as Latin-1", () => expect(all(u8(0xf0, 0x8f, 0x80, 0x80))).toBe("ð\u008f\u0080\u0080"));
  it("reads an encoded surrogate as Latin-1", () => expect(all(u8(0xed, 0xa0, 0x80))).toBe("í \u0080"));
  it("reads sequences above U+10FFFF and never-valid lead bytes as Latin-1", () => {
    expect(all(u8(0xf4, 0x90, 0x80, 0x80))).toBe("ô\u0090\u0080\u0080");
    expect(all(u8(0xf8))).toBe("ø");
    expect(all(u8(0xff))).toBe("ÿ");
  });
  it("starts in the given encoding and exposes it", () => {
    const d = new TolerantDecoder("latin1");
    expect(d.encoding).toBe("latin1");
    expect(d.decode(u8(0xc3, 0xa9))).toBe("Ã©");
  });
  it("flush releases held bytes as Latin-1", () => {
    const d = new TolerantDecoder();
    expect(d.decode(u8(0xe9))).toBe("");
    expect(d.flush()).toBe("é");
    expect(d.decode(u8(0x41))).toBe("A");
  });
  it("does not hold a prefix that can no longer become valid", () => {
    const d = new TolerantDecoder();
    expect(d.decode(u8(0xc0))).toBe("À");
    expect(d.decode(u8(0xe0, 0x80))).toBe("à\u0080");
  });
  it("releases held bytes as Latin-1 when switching to latin1", () => {
    const d = new TolerantDecoder();
    expect(d.decode(u8(0xe2, 0x82))).toBe("");
    d.setEncoding("latin1");
    expect(d.decode(u8(0x41))).toBe("â\u0082A");
  });
});

describe("encodeLine", () => {
  it("encodes UTF-8 and ends with CR LF", () => expect([...encodeLine("é", "utf-8")]).toEqual([0xc3, 0xa9, 13, 10]));
  it("encodes Latin-1, doubling 255 and replacing what does not fit", () => {
    expect([...encodeLine("éÿ€", "latin1")]).toEqual([0xe9, 255, 255, 0x3f, 13, 10]);
  });
  it("sends an empty line as CR LF", () => expect([...encodeLine("", "utf-8")]).toEqual([13, 10]));
});
