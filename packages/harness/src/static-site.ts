import { createServer } from "node:http";
import type { Server } from "node:http";
import type { Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

async function statOrUndefined(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path);
  } catch (err) {
    const code = err instanceof Error && "code" in err ? err.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
}

/** Resolve a request path to a file under `root`, or undefined (missing, escaping, or undecodable). */
async function locate(root: string, urlPath: string): Promise<string | undefined> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (decoded.includes("\0")) return undefined;
  const target = resolve(root, "." + decoded);
  if (target !== root && !target.startsWith(root + sep)) return undefined;
  const info = await statOrUndefined(target);
  if (info?.isFile()) return target;
  if (info?.isDirectory()) {
    const index = resolve(target, "index.html");
    if ((await statOrUndefined(index))?.isFile()) return index;
  }
  return undefined;
}

/** Serve `dir` over HTTP on a free localhost port. Only GET and HEAD. */
export async function startStaticSite(dir: string): Promise<{ origin: string; stop(): Promise<void> }> {
  const root = resolve(dir);
  const server: Server = createServer((req, res) => {
    void (async () => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { Allow: "GET, HEAD" }).end();
        return;
      }
      const urlPath = (req.url ?? "/").split(/[?#]/)[0] ?? "/";
      const file = await locate(root, urlPath);
      if (!file) {
        res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, {
        "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
        "Content-Length": body.length,
      });
      res.end(req.method === "HEAD" ? undefined : body);
    })().catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`static-site: ${req.method} ${req.url}: ${message}\n`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.listen(0, "localhost", () => {
      server.off("error", fail);
      ready();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("static site did not bind a TCP port");
  const { port } = address;

  return {
    origin: `http://localhost:${port}`,
    stop: () =>
      new Promise<void>((done, fail) => {
        server.close((err) => (err ? fail(err) : done()));
        server.closeAllConnections();
      }),
  };
}
