import { startServer } from "@muddown/harness";
import type { StartServerOptions, TestServer } from "@muddown/harness";
import { expect, test as base } from "@playwright/test";
import type { Page } from "@playwright/test";

let active: TestServer | undefined;

/** Call at the top of a spec file: one game server per file, started with websiteOrigin = E2E_SITE_ORIGIN. */
export function useBrowserServer(options?: StartServerOptions): { readonly server: TestServer } {
  test.beforeAll(async () => {
    const websiteOrigin = process.env.E2E_SITE_ORIGIN;
    if (!websiteOrigin) throw new Error("E2E_SITE_ORIGIN is not set; the Playwright globalSetup did not run");
    active = await startServer({ ...options, websiteOrigin });
  });

  test.afterEach(async () => {
    if (!active) return;
    await active.closeSessions();
    expect(active.takeProblems()).toEqual([]);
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

interface Problem {
  text: string;
  declarable: boolean;
}

const declaredByPage = new WeakMap<Page, RegExp[]>();

export const test = base.extend<{ expectPageError: (pattern: RegExp) => void }>({
  page: async ({ page }, use) => {
    const server = active;
    if (!server) throw new Error("page fixture requires useBrowserServer() in this spec file");
    const authMe = `${server.httpUrl}/auth/me`;
    await page.addInitScript((apiBase) => {
      Reflect.set(window, "__MUDDOWN_API_BASE__", apiBase);
    }, server.httpUrl);

    const problems: Problem[] = [];
    page.on("pageerror", (err) => {
      problems.push({ text: `pageerror: ${err.message}`, declarable: false });
    });
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      // Chromium logs the 401 for the guest-detection probe as a console error.
      if (msg.location().url === authMe && msg.text().includes("401")) return;
      problems.push({ text: `console.error: ${msg.text()} (${msg.location().url})`, declarable: true });
    });
    page.on("response", (res) => {
      if (res.status() < 400) return;
      if (res.status() === 401 && res.url() === authMe) return;
      problems.push({ text: `HTTP ${res.status()}: ${res.url()}`, declarable: true });
    });
    page.on("requestfailed", (req) => {
      problems.push({ text: `request failed: ${req.url()} (${req.failure()?.errorText ?? "unknown"})`, declarable: true });
    });

    const declared: RegExp[] = [];
    declaredByPage.set(page, declared);
    await use(page);

    const undeclared = problems.filter((p) => !(p.declarable && declared.some((re) => re.test(p.text))));
    expect(undeclared.map((p) => p.text), "undeclared page problems").toEqual([]);
  },
  expectPageError: async ({ page }, use) => {
    await use((pattern) => {
      declaredByPage.get(page)?.push(pattern);
    });
  },
});

export { expect } from "@playwright/test";
