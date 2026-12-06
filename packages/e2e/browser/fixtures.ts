import { startServer } from "@muddown/harness";
import type { StartServerOptions, TestServer } from "@muddown/harness";
import { expect, test as base } from "@playwright/test";

let active: TestServer | undefined;

/** Call at the top of a spec file: one game server per file, started with websiteOrigin = E2E_SITE_ORIGIN. */
export function useBrowserServer(options?: StartServerOptions): { readonly server: TestServer } {
  test.beforeAll(async () => {
    const websiteOrigin = process.env.E2E_SITE_ORIGIN;
    if (!websiteOrigin) throw new Error("E2E_SITE_ORIGIN is not set; the Playwright globalSetup did not run");
    active = await startServer({ ...options, websiteOrigin });
  });

  test.afterAll(async () => {
    const current = active;
    active = undefined;
    await current?.stop();
  });

  return {
    get server(): TestServer {
      if (!active) throw new Error("useBrowserServer(): server is not started; use it inside a test or hook");
      return active;
    },
  };
}

export const test = base.extend({
  page: async ({ page }, use) => {
    const server = active;
    if (!server) throw new Error("page fixture requires useBrowserServer() in this spec file");
    const authMe = `${server.httpUrl}/auth/me`;
    await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
      route.fulfill({ status: 200, contentType: "text/css", body: "" }),
    );
    await page.addInitScript((apiBase) => {
      Reflect.set(window, "__MUDDOWN_API_BASE__", apiBase);
    }, server.httpUrl);

    const problems: string[] = [];
    page.on("pageerror", (err) => {
      problems.push(`pageerror: ${err.message}`);
    });
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      // Chromium logs the 401 for the guest-detection probe as a console error.
      if (msg.location().url === authMe && msg.text().includes("401")) return;
      // Chromium logs a refused WebSocket connection as a console error; the game stubs listen on localhost only.
      if (/^WebSocket connection to 'wss?:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+\/?' failed/.test(msg.text())) return;
      problems.push(`console.error: ${msg.text()} (${msg.location().url})`);
    });
    page.on("response", (res) => {
      if (res.status() < 400) return;
      if (res.status() === 401 && res.url() === authMe) return;
      problems.push(`HTTP ${res.status()}: ${res.url()}`);
    });
    page.on("requestfailed", (req) => {
      problems.push(`request failed: ${req.url()} (${req.failure()?.errorText ?? "unknown"})`);
    });

    await use(page);

    // Snapshot before closing: close() aborts in-flight requests, which would report as failures.
    const pageProblems = [...problems];
    // Close the page first so the server has seen the disconnect before problems are collected.
    let serverProblems: string[];
    try {
      await page.close();
      await server.closeSessions();
    } finally {
      serverProblems = server.takeProblems();
    }
    expect({ page: pageProblems, server: serverProblems }).toEqual({ page: [], server: [] });
  },
});

export { expect } from "@playwright/test";
