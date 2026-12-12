import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import type { LinkRecord } from "@muddown/shared";
import { LINK_FEATURES, type LinkFeature } from "../src/constants.js";
import { readLink } from "../src/links.js";
import { decodePercent } from "../src/percent.js";

interface Row {
  id: string;
  uri: string;
  features?: LinkFeature[];
  presets?: Record<string, unknown>;
  record: LinkRecord | null;
}

const rows: Row[] = JSON.parse(readFileSync(new URL("./link-table.json", import.meta.url), "utf8"));
const allButGmcp = LINK_FEATURES.filter((name) => name !== "OSC_HYPERLINKS_GMCP");

describe("link table", () => {
  it("has unique ids", () => {
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  });

  it.each(rows.map((row) => [row.id, row] as const))("%s", (_id, row) => {
    const context = { features: new Set(row.features ?? allButGmcp), presets: row.presets };
    expect(readLink(row.uri, context)).toEqual(row.record);
  });
});

describe("readLink", () => {
  it("never throws", () => {
    const context = { features: new Set<LinkFeature>(LINK_FEATURES) };
    for (const uri of ["%", "send:%E0%A4%A", "mailto:%", "mailto:a?to=%FF&subject=%", "https://%", "mailto:\ud800@x.com", "mailto:a@x.com?subject=\udc00", "mailto:a@x.com?body=\udc00", "\ud800", "http://[::1"]) {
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
});
