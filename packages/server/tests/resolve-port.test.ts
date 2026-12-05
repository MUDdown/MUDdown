import { describe, it, expect } from "vitest";
import { resolvePort } from "../src/helpers.js";

describe("resolvePort", () => {
  it("returns 0 for '0' so the OS picks a free port", () => expect(resolvePort("0")).toBe(0));
  it("returns a valid port unchanged", () => expect(resolvePort("4000")).toBe(4000));
  it.each([undefined, "", "abc", "-1", "65536", "3300.5"])("falls back to 3300 for %s", (raw) => {
    expect(resolvePort(raw)).toBe(3300);
  });
});
