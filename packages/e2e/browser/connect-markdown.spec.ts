import { markdownScript, MD_OFF, MD_ON, mdOn, startTelnetStub } from "@muddown/harness";
import type { StubStep } from "@muddown/harness";
import type { Page } from "@playwright/test";
import { FIXTURE_WORLD } from "../fixture-world.js";
import { expect, test, useBrowserServer } from "./fixtures.js";

// The site layout calls /auth/me on every page.
useBrowserServer({ worldDir: FIXTURE_WORLD });

const IAC_GA = Uint8Array.from([255, 249]);

/** Opens /connect, connects to a stub playing `steps` after the MARKDOWN negotiation, runs `body`, and stops the stub. */
async function play(page: Page, steps: StubStep[], body: () => Promise<void>): Promise<void> {
  const stub = await startTelnetStub({ script: markdownScript(steps) });
  try {
    const [authMe] = await Promise.all([
      page.waitForResponse((res) => new URL(res.url()).pathname === "/auth/me"),
      page.goto(process.env.E2E_SITE_ORIGIN + "/connect/"),
    ]);
    await authMe.finished();
    await page.locator("#connect-address").fill(stub.url);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await body();
    expect(stub.problems()).toEqual([]);
  } finally {
    await stub.stop();
  }
}

test("draws a heading, a nested list and a code block", async ({ page }) => {
  const message = MD_ON + "## The Forge\r\nThe anvil is still warm.\r\n- tongs\r\n  - small tongs\r\n```\r\n    four spaces in\r\n```\r\n" + MD_OFF;
  await play(page, [{ send: message }], async () => {
    const log = page.getByRole("log");
    await expect(log.getByRole("heading", { level: 2, name: "The Forge" })).toBeVisible();
    await expect(log.locator("ul ul li")).toHaveText("small tongs");
    const code = log.locator(".md-code-line");
    await expect(code).toHaveCount(1);
    expect(await code.textContent()).toBe("    four spaces in");
    const fonts = await page.evaluate(() => {
      const family = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`${selector} not found`);
        return getComputedStyle(element).fontFamily;
      };
      return { mono: family("#connect-session"), code: family("#connect-output .md-code-line"), paragraph: family("#connect-output p.md-line") };
    });
    expect(fonts.code).toBe(fonts.mono);
    expect(fonts.paragraph).not.toBe(fonts.mono);
  });
});

test("draws a table with the game's hints", async ({ page }) => {
  const message = mdOn("grid=all:stripes=rows:rowheaders=1") + "| Item | Price |\r\n|---|--:|\r\n| sword | 12 |\r\n| lamp | 3 |\r\n" + MD_OFF;
  await play(page, [{ send: message }], async () => {
    const log = page.getByRole("log");
    await expect(log.getByRole("columnheader", { name: "Item" })).toBeVisible();
    await expect(log.getByRole("rowheader", { name: "sword" })).toBeVisible();
    await expect(log.locator("table")).toHaveAttribute("data-grid", "all");
    await expect(log.locator("table")).toHaveAttribute("data-stripes", "rows");
  });
});

test("folds and unfolds a section from the keyboard", async ({ page }) => {
  const message = MD_ON + "<details>\r\n<summary>Old news</summary>\r\nThe mill burned down.\r\n</details>\r\n" + MD_OFF;
  await play(page, [{ send: message }], async () => {
    const log = page.getByRole("log");
    const summary = log.locator("summary");
    const hidden = log.getByText("The mill burned down.");
    await expect(summary).toHaveText("Old news");
    await expect(hidden).toBeHidden();
    await page.locator("#connect-output").focus();
    await page.keyboard.press("Tab");
    await expect(summary).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(hidden).toBeVisible();
    await page.keyboard.press("Space");
    await expect(hidden).toBeHidden();
    await expect(hidden).toHaveCount(1);
  });
});

test("draws a table that arrives in two pieces as one table", async ({ page }) => {
  await play(page, [
    { send: MD_ON + "| Item | Price |\r\n|---|---|\r\n| rope | 2 |\r\n" },
    { wait: 100 },
    { send: "| torch | 1 |\r\n" + MD_OFF },
  ], async () => {
    const log = page.getByRole("log");
    await expect(log).toContainText("torch");
    await expect(log.locator("table")).toHaveCount(1);
    await expect(log.locator("table tbody tr")).toHaveCount(2);
  });
});

test("carries a list on past a prompt in the middle of it", async ({ page }) => {
  await play(page, [
    { send: MD_ON + "- feed the goats\r\n- mend the fence\r\n> " },
    { send: IAC_GA },
    { wait: 100 },
    { send: "  with the new nails\r\n- bring in the hay\r\n" + MD_OFF },
  ], async () => {
    const output = page.locator("#connect-output");
    await expect(output).toContainText("bring in the hay");
    const shown = output.locator(".md-item-text, .md-continuation, .term-prompt");
    await expect(shown).toHaveText(["feed the goats", "mend the fence", ">", "with the new nails", "bring in the hay"]);
    for (const text of ["feed the goats", "mend the fence", "with the new nails", "bring in the hay"]) {
      await expect(output.getByText(text)).toBeVisible();
    }
    await expect(output.locator("li .md-continuation")).toHaveText("with the new nails");
  });
});

test("draws a hostile message as text", async ({ page }) => {
  const message = MD_ON +
    "[drop](<cmd:drop all>)\r\n[look](cmd:look)\r\n[x](javascript:alert(1))\r\n" +
    "<script>window.__x = 1</script>\r\n<img src=x onerror=\"window.__x = 1\">\r\n```\r\nnever closed\r\n" +
    MD_OFF + "plain after\r\n";
  await play(page, [{ send: message }], async () => {
    const output = page.locator("#connect-output");
    await expect(output).toContainText("plain after");
    await expect(output).toContainText("never closed");
    await expect(output.locator("a")).toHaveCount(0);
    await expect(output.locator("script")).toHaveCount(0);
    await expect(output.locator("img")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __x?: unknown }).__x)).toBeUndefined();
    await expect(output).not.toContainText("cmd:");
    await expect(output).toContainText("drop");
    await expect(output).toContainText("look");
    await expect(output).toContainText("<script>window.__x = 1</script>");
    await expect(output.locator(".term-line", { hasText: "plain after" })).toHaveCount(1);
  });
});

test("shows Markdown as plain text when the game has not turned it on", async ({ page }) => {
  await play(page, [{ send: "a **stars** line\r\n" }], async () => {
    const output = page.locator("#connect-output");
    await expect(output.locator(".term-line", { hasText: "a **stars** line" })).toHaveCount(1);
    await expect(output.locator("strong")).toHaveCount(0);
  });
});

test("keeps at most 5,000 lines of Markdown", async ({ page }) => {
  const numbered = Array.from({ length: 5200 }, (_, i) => `paragraph ${String(i + 1).padStart(4, "0")}\r\n`);
  const frames: StubStep[] = [];
  for (let i = 0; i < numbered.length; i += 400) frames.push({ send: (i === 0 ? MD_ON : "") + numbered.slice(i, i + 400).join("") });
  frames.push({ send: MD_OFF });
  await play(page, frames, async () => {
    const output = page.locator("#connect-output");
    const last = output.getByText("paragraph 5200");
    await expect(last).toBeVisible();
    const kept = await output.locator(".md-line, .term-line").count();
    expect(kept).toBeLessThanOrEqual(5000);
    await expect(output).not.toContainText("paragraph 0001");
  });
});
