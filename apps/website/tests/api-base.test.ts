import { describe, it, expect } from "vitest";
import { resolveApiBase } from "../src/lib/api-base.ts";

const loc = { protocol: "http:", hostname: "localhost", port: "4321", origin: "http://localhost:4321" };

describe("resolveApiBase", () => {
  it("prefers a string override", () =>
    expect(resolveApiBase({ override: "http://localhost:5555", publicApiBase: "https://api.example", location: loc })).toBe("http://localhost:5555"));

  it.each([undefined, "", 5, null, {}])("ignores a non-string or empty override (%s)", (override) =>
    expect(resolveApiBase({ override, publicApiBase: "https://api.example", location: loc })).toBe("https://api.example"));

  it("falls back to port 3300 on the page's host when the page has a port", () =>
    expect(resolveApiBase({ override: undefined, publicApiBase: undefined, location: loc })).toBe("http://localhost:3300"));

  it("falls back to the page's origin when it has no port", () =>
    expect(resolveApiBase({ override: undefined, publicApiBase: "", location: { protocol: "https:", hostname: "muddown.com", port: "", origin: "https://muddown.com" } })).toBe("https://muddown.com"));
});
