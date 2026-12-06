import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");

function readSource(relPath: string): string {
  return readFileSync(join(ROOT, relPath), "utf-8");
}

function headerLines(source: string): string[] {
  return source
    .split("\n")
    .filter((line) => line.startsWith("add_header "))
    .map((line) => line.replace(/connect-src [^;]*;/, "connect-src PLACEHOLDER;"));
}

describe("nginx policy for the connect page", () => {
  it("the connect snippet differs from the site snippet only in connect-src", () => {
    const site = readSource("deploy/nginx/security-headers.conf");
    const connect = readSource("deploy/nginx/security-headers-connect.conf");
    expect(site).toContain("connect-src 'self' wss://muddown.com wss://www.muddown.com;");
    expect(connect).toContain("connect-src 'self' wss:;");
    const siteHeaders = headerLines(site);
    expect(siteHeaders.length).toBeGreaterThan(0);
    expect(headerLines(connect)).toEqual(siteHeaders);
  });

  it("the site config serves /connect with the connect snippet", () => {
    const conf = readSource("deploy/nginx/muddown.conf");
    expect(conf).toMatch(
      /location \^~ \/connect \{[^}]*include snippets\/muddown-security-headers-connect\.conf;[^}]*\}/,
    );
  });

  it.each(["deploy/setup.sh", "deploy/patch-nginx.sh"])(
    "%s copies the connect snippet",
    (script) => {
      const source = readSource(script);
      expect(source).toContain("security-headers-connect.conf");
      expect(source).toContain("muddown-security-headers-connect.conf");
    },
  );
});
