import { describe, it, expect } from "vitest";
import type { LinkPresets } from "@muddown/shared";
import { LINK_FEATURES, MAX_PRESETS, type LinkFeature } from "../src/constants.js";
import { definePreset, readLink, readPreset } from "../src/links.js";

const C = (value: unknown): string => encodeURIComponent(JSON.stringify(value));
const features = new Set<LinkFeature>(LINK_FEATURES);

describe("readPreset", () => {
  it("gives the name and the configuration with short names expanded", () => {
    expect(readPreset(`preset:danger?config=${C({ s: { c: "red", b: true }, t: "Danger" })}`, true)).toEqual({
      name: "danger",
      config: { style: { color: "red", bold: true }, tooltip: "Danger" },
    });
  });
  it("reads a configuration sent as raw JSON, as in the standard's example", () => {
    expect(readPreset('preset:danger?config={"s":{"c":"red","b":true}}', true)).toEqual({
      name: "danger",
      config: { style: { color: "red", bold: true } },
    });
  });
  it("keeps short names when not compact", () => {
    expect(readPreset(`preset:danger?config=${C({ t: "x" })}`, false)).toEqual({ name: "danger", config: { t: "x" } });
  });
  it("gives nothing for a preset with no name, or another scheme", () => {
    expect(readPreset(`preset:?config=${C({ tooltip: "t" })}`, true)).toBeNull();
    expect(readPreset("send:x", true)).toBeNull();
    expect(readPreset(`PRESET:danger?config=${C({ tooltip: "t" })}`, true)).toBeNull();
  });
  it("takes the name as written", () => {
    expect(readPreset(`preset:a%20b?config=${C({ tooltip: "t" })}`, true)?.name).toBe("a%20b");
  });
  it("gives an empty configuration when there is none to read", () => {
    expect(readPreset("preset:plain", true)).toEqual({ name: "plain", config: {} });
    expect(readPreset("preset:plain?config=%7Bnot", true)).toEqual({ name: "plain", config: {} });
  });
  it("does not end the configuration at #", () => {
    expect(readPreset(`preset:p#1?config=${C({ tooltip: "t" })}`, true)).toEqual({ name: "p#1", config: { tooltip: "t" } });
  });
});

describe("definePreset", () => {
  it("returns a new table and leaves the old one unchanged", () => {
    const first = definePreset(undefined, "a", { tooltip: "1" });
    const second = definePreset(first, "b", { tooltip: "2" });
    expect(second).not.toBe(first);
    expect(Object.keys(first)).toEqual(["a"]);
    expect(Object.keys(second)).toEqual(["a", "b"]);
    expect(Object.getPrototypeOf(second)).toBeNull();
  });
  it("replaces a second definition", () => {
    const table = definePreset(definePreset(undefined, "a", { tooltip: "1" }), "a", { tooltip: "2" });
    expect(table["a"]).toEqual({ tooltip: "2" });
  });
  it("ignores the 257th new name and keeps the first 256", () => {
    let table: LinkPresets | undefined;
    for (let i = 0; i <= MAX_PRESETS; i++) table = definePreset(table, `p${i}`, { tooltip: `${i}` });
    expect(MAX_PRESETS).toBe(256);
    expect(Object.keys(table ?? {})).toHaveLength(256);
    expect(Object.hasOwn(table ?? {}, "p255")).toBe(true);
    expect(Object.hasOwn(table ?? {}, "p256")).toBe(false);
    const replaced = definePreset(table, "p0", { tooltip: "again" });
    expect(replaced["p0"]).toEqual({ tooltip: "again" });
  });
  it("stores and finds a preset named __proto__ without polluting", () => {
    const table = definePreset(undefined, "__proto__", { tooltip: "x", polluted: true });
    expect(Object.hasOwn(table, "__proto__")).toBe(true);
    expect(readLink("send:a?preset=__proto__", { features, presets: table })).toEqual({
      action: { kind: "send", command: "a" },
      config: { tooltip: "x" },
    });
    expect(Reflect.get({}, "polluted")).toBeUndefined();
  });
});

describe("presets in readLink", () => {
  it("does not find a name inherited by a plain object", () => {
    for (const name of ["__proto__", "constructor", "toString"]) {
      expect(readLink(`send:a?preset=${name}`, { features, presets: {} })).toEqual({ action: { kind: "send", command: "a" } });
    }
  });
  it("merges without polluting", () => {
    const presets = definePreset(undefined, "p", { style: { color: "red" } });
    const record = readLink(`send:a?preset=p&config=${encodeURIComponent('{"__proto__":{"polluted":1},"style":{"__proto__":{"polluted":1}}}')}`, { features, presets });
    expect(record).toEqual({ action: { kind: "send", command: "a" }, config: { style: { color: { r: 255, g: 0, b: 0 } } } });
    expect(Reflect.get({}, "polluted")).toBeUndefined();
  });
  it("uses the first preset parameter with a name", () => {
    const presets = definePreset(undefined, "p", { tooltip: "t" });
    expect(readLink("send:a?preset=&preset=p", { features, presets })?.config).toEqual({ tooltip: "t" });
  });
  it("decodes the parameter's value, as every parameter value is", () => {
    const presets = definePreset(undefined, "a b", { tooltip: "t" });
    expect(readLink("send:x?preset=a%20b", { features, presets })?.config).toEqual({ tooltip: "t" });
  });
  it("leaves the preset as it was defined", () => {
    const config = { style: { color: "red" } };
    const presets = definePreset(undefined, "p", config);
    readLink(`send:a?preset=p&config=${C({ style: { bold: true } })}`, { features, presets });
    expect(config).toEqual({ style: { color: "red" } });
  });
});
