import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import type { LinkPresets, LinkRecord } from "@muddown/shared";
import { LINK_FEATURES, type LinkFeature } from "../src/constants.js";
import { definePreset, readLink } from "../src/links.js";
import { decodePercent } from "../src/percent.js";

interface Row {
  id: string;
  uri: string;
  features?: LinkFeature[];
  presets?: Record<string, { [name: string]: unknown }>;
  record: LinkRecord | null;
}

const rows: Row[] = JSON.parse(readFileSync(new URL("./link-table.json", import.meta.url), "utf8"));
const allButGmcp = LINK_FEATURES.filter((name) => name !== "OSC_HYPERLINKS_GMCP");

describe("link table", () => {
  it("has unique ids", () => {
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  });

  it.each(rows.map((row) => [row.id, row] as const))("%s", (_id, row) => {
    let presets: LinkPresets | undefined;
    for (const [name, config] of Object.entries(row.presets ?? {})) presets = definePreset(presets, name, config);
    const context = { features: new Set(row.features ?? allButGmcp), presets };
    expect(readLink(row.uri, context)).toEqual(row.record);
  });
});

describe("readLink", () => {
  it("never throws", () => {
    const context = { features: new Set<LinkFeature>(LINK_FEATURES) };
    for (const uri of ["%", "send:%E0%A4%A", "mailto:%", "mailto:a?to=%FF&subject=%", "https://%", "mailto:\ud800@x.com", "mailto:a@x.com?subject=\udc00", "mailto:a@x.com?body=\udc00", "\ud800", "http://[::1",
      "send:x?config=%7B%22menu%22%3A%5B%7B%22a%22%3A%22%25%22%7D%2C%7B%22b%22%3A%22https%3A%2F%2F%5B%22%7D%5D%7D",
      "send:x?config=%7B%22visibility%22%3A%7B%22action%22%3A%5B1%2C2%5D%2C%22expire%22%3A5%7D%2C%22title%22%3A%7B%7D%7D",
      "send:x?preset=%&preset=__proto__&preset=constructor&preset=toString"]) {
      expect(() => readLink(uri, context)).not.toThrow();
    }
  });
});

describe("decodePercent", () => {
  it("decodes runs as UTF-8 and keeps what is not valid", () => {
    expect(decodePercent("%C3%A9%20%E2%82%AC")).toBe("é €");
    expect(decodePercent("%C3 %A9")).toBe("%C3 %A9");
    expect(decodePercent("%E2%82")).toBe("%E2%82");
    expect(decodePercent("100%")).toBe("100%");
  });
  it("keeps only the triplets that are not valid UTF-8", () => {
    expect(decodePercent("caf%E9%20noir")).toBe("caf%E9 noir");
    expect(decodePercent("%E2%82%C3%A9")).toBe("%E2%82é");
    expect(decodePercent("%C3%A9%FF%E2%82%AC")).toBe("é%FF€");
    expect(decodePercent("%ED%A0%80%41")).toBe("%ED%A0%80A");
  });
});
