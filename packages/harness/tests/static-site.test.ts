import { request } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStaticSite } from "../src/static-site.js";

let root: string;
let outer: string;
let dottedOuter: string;
let dotted: Awaited<ReturnType<typeof startStaticSite>>;
let site: Awaited<ReturnType<typeof startStaticSite>>;

beforeAll(async () => {
  outer = await mkdtemp(join(tmpdir(), "static-site-"));
  root = join(outer, "dist");
  await mkdir(join(root, "play"), { recursive: true });
  await writeFile(join(root, "index.html"), "<h1>home</h1>");
  await writeFile(join(root, "play", "index.html"), "<h1>play</h1>");
  await writeFile(join(root, "app.js"), "export {};");
  await writeFile(join(outer, "package.json"), '{"secret":true}');
  await writeFile(join(root, "LICENSE"), "MIT");
  site = await startStaticSite(root);
  dottedOuter = await mkdtemp(join(tmpdir(), "static-site-dotted-"));
  const dottedRoot = join(dottedOuter, "site.v1");
  await mkdir(dottedRoot);
  await writeFile(join(dottedRoot, "index.html"), "<h1>dotted</h1>");
  dotted = await startStaticSite(dottedRoot);
});

afterAll(async () => {
  await site.stop();
  await dotted.stop();
  await rm(dottedOuter, { recursive: true, force: true });
  await rm(outer, { recursive: true, force: true });
});

function rawStatus(origin: string, path: string, method = "GET"): Promise<number> {
  return new Promise((resolve, reject) => {
    const { port } = new URL(origin);
    const req = request({ host: "localhost", port, path, method }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("startStaticSite", () => {
  it("serves index.html for a directory path", async () => {
    for (const path of ["/", "/play", "/play/"]) {
      const res = await fetch(site.origin + path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
    }
    expect(await (await fetch(site.origin + "/play")).text()).toBe("<h1>play</h1>");
  });

  it("serves index.html when the root directory name has an extension", async () => {
    const res = await fetch(dotted.origin + "/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>dotted</h1>");
  });

  it("serves an extensionless file", async () => {
    const res = await fetch(site.origin + "/LICENSE");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/octet-stream");
    expect(await res.text()).toBe("MIT");
  });

  it("serves a file with its content type", async () => {
    const res = await fetch(site.origin + "/app.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(await res.text()).toBe("export {};");
  });

  it("returns 404 for a missing file", async () => {
    expect((await fetch(site.origin + "/nope.js")).status).toBe(404);
    expect((await fetch(site.origin + "/nope")).status).toBe(404);
  });

  it("returns 404 for a path escaping the root", async () => {
    for (const path of ["/../package.json", "/%2e%2e/package.json", "/%2e%2e%2fpackage.json", "/play/../../package.json"]) {
      expect(await rawStatus(site.origin, path), path).toBe(404);
    }
  });

  it("returns 404 for malformed percent-encoding", async () => {
    expect(await rawStatus(site.origin, "/%E0%A4%A")).toBe(404);
  });

  it("answers HEAD with headers and an empty body", async () => {
    const res = await fetch(site.origin + "/app.js", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(res.headers.get("content-length")).toBe(String("export {};".length));
    expect(await res.text()).toBe("");
  });

  it("rejects POST with 405", async () => {
    const res = await fetch(site.origin + "/app.js", { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });

  it("ignores the query string", async () => {
    const res = await fetch(site.origin + "/app.js?v=1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("export {};");
  });

  it("listens on a free port", async () => {
    const other = await startStaticSite(root);
    try {
      expect(other.origin).toMatch(/^http:\/\/localhost:\d+$/);
      expect(other.origin).not.toBe(site.origin);
    } finally {
      await other.stop();
    }
  });
});
