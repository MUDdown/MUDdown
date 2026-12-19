import { describe, it, expect } from "vitest";
import { LINK_FEATURES, type LinkFeature } from "../src/constants.js";
import { NAMED_COLORS } from "../src/link-colors.js";
import { checkConfig, parseConfig, readBoolean, readColor } from "../src/link-config.js";

const context = { features: new Set<LinkFeature>(LINK_FEATURES) };

describe("readBoolean", () => {
  it("reads the forms of true and false", () => {
    for (const value of [true, "true", "TRUE", "1", 1]) expect(readBoolean(value)).toBe(true);
    for (const value of [false, "false", "False", "0", 0]) expect(readBoolean(value)).toBe(false);
  });
  it("gives nothing for anything else", () => {
    for (const value of ["yes", 2, null, {}, undefined, []]) expect(readBoolean(value)).toBeUndefined();
  });
});

describe("readColor", () => {
  it("reads names, hex and rgb()", () => {
    expect(readColor("DodgerBlue")).toEqual({ r: 30, g: 144, b: 255 });
    expect(readColor("#F60")).toEqual({ r: 255, g: 102, b: 0 });
    expect(readColor("#ff6600")).toEqual({ r: 255, g: 102, b: 0 });
    expect(readColor("rgb(255,0,0)")).toEqual({ r: 255, g: 0, b: 0 });
    expect(readColor("rgb( 100% , 0% , 50% )")).toEqual({ r: 255, g: 0, b: 128 });
  });
  it("gives nothing for a color it cannot read", () => {
    for (const value of ["rgb(256,0,0)", "#ff66", "transparent", "currentcolor", "url(x)", 5, "rgb(101%,0,0)", "rgb(1,2)"]) {
      expect(readColor(value)).toBeUndefined();
    }
  });
  it("knows the 148 CSS names", () => {
    expect(NAMED_COLORS.size).toBe(148);
    expect(readColor("rebeccapurple")).toEqual({ r: 102, g: 51, b: 153 });
  });
});

describe("parseConfig", () => {
  it("decodes once and parses", () => {
    expect(parseConfig(encodeURIComponent('{"tooltip":"a%20b"}'), false)).toEqual({ tooltip: "a%20b" });
  });
  it("refuses what is not an object", () => {
    for (const text of ["[1]", "1", "null", "{not", ""]) expect(parseConfig(text, false)).toBeNull();
  });
  it("allows 16 levels and refuses 17", () => {
    const nest = (levels: number): string => '{"a":'.repeat(levels - 1) + "{}" + "}".repeat(levels - 1);
    expect(parseConfig(nest(16), false)).not.toBeNull();
    expect(parseConfig(nest(17), false)).toBeNull();
    expect(parseConfig("[".repeat(17) + "]".repeat(17), false)).toBeNull();
    expect(parseConfig('{"a":' + "[".repeat(15) + "]".repeat(15) + "}", false)).not.toBeNull();
    expect(parseConfig('{"a":' + "[".repeat(16) + "]".repeat(16) + "}", false)).toBeNull();
  });
  it("never throws on very deep input", () => {
    expect(() => parseConfig("[".repeat(200000), true)).not.toThrow();
    expect(parseConfig("{".repeat(200000), true)).toBeNull();
  });
  it("expands short names only when compact", () => {
    const text = '{"s":{"c":"red","d":{"c":"gray"},"al":{"u":true}},"d":true,"ti":{"s":{"b":true}},"m":[{"c":"send:x"}]}';
    expect(parseConfig(text, true)).toEqual({
      style: { color: "red", disabled: { color: "gray" }, "any-link": { underline: true } },
      disabled: true,
      title: { style: { bold: true } },
      menu: [{ c: "send:x" }],
    });
    expect(parseConfig(text, false)).toHaveProperty("s");
  });
  it("lets a full name win over its short name", () => {
    expect(parseConfig('{"tooltip":"full","t":"short"}', true)).toEqual({ tooltip: "full" });
    expect(parseConfig('{"t":"short","tooltip":"full"}', true)).toEqual({ tooltip: "full" });
    expect(parseConfig('{"s":{"color":"red","c":"blue"}}', true)).toEqual({ style: { color: "red" } });
  });
  it("keeps a __proto__ member harmless", () => {
    const result = parseConfig('{"__proto__":{"tooltip":"x"},"t":"y"}', true);
    expect(result).not.toBeNull();
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });
});

describe("checkConfig", () => {
  it("keeps what it reads and drops the rest", () => {
    expect(checkConfig({ style: { color: "red" }, tooltip: "t", nope: 1 }, context)).toEqual({ style: { color: { r: 255, g: 0, b: 0 } }, tooltip: "t" });
  });
  it("gives nothing when nothing remains", () => {
    expect(checkConfig({}, context)).toBeUndefined();
    expect(checkConfig({ style: 5, tooltip: 5 }, context)).toBeUndefined();
    expect(checkConfig({ style: {} }, context)).toBeUndefined();
  });
  it("reads line styles", () => {
    const read = (underline: unknown) => checkConfig({ style: { underline } }, context)?.style?.underline;
    expect(read(true)).toBe("solid");
    expect(read(false)).toBe(false);
    expect(read("wavy")).toBe("wavy");
    expect(read("dashed")).toBe("dashed");
    expect(read("WAVY")).toBe("wavy");
    expect(read("TRUE")).toBe("solid");
    expect(read("0")).toBe(false);
    expect(read(1)).toBe("solid");
    expect(read(5)).toBeUndefined();
    expect(read(null)).toBeUndefined();
  });
});
