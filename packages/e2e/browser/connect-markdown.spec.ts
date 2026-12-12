import { markdownScript, MD_OFF, MD_ON, mdChange, mdOn, startTelnetStub } from "@muddown/harness";
import type { StubStep, TelnetStub } from "@muddown/harness";
import type { Page } from "@playwright/test";
import { FIXTURE_WORLD } from "../fixture-world.js";
import { expect, test, useBrowserServer } from "./fixtures.js";

// The site layout calls /auth/me on every page.
useBrowserServer({ worldDir: FIXTURE_WORLD });

const IAC_GA = Uint8Array.from([255, 249]);

/** Opens /connect, connects to a stub playing `steps` after the MARKDOWN negotiation, runs `body`, and stops the stub. */
async function play(page: Page, steps: StubStep[], body: (stub: TelnetStub) => Promise<void>): Promise<void> {
  const stub = await startTelnetStub({ script: markdownScript(steps) });
  try {
    const [authMe] = await Promise.all([
      page.waitForResponse((res) => new URL(res.url()).pathname === "/auth/me"),
      page.goto(process.env.E2E_SITE_ORIGIN + "/connect/"),
    ]);
    await authMe.finished();
    await page.locator("#connect-address").fill(stub.url);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await body(stub);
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

test("shows a table's header row once when a command is echoed before its delimiter row", async ({ page }) => {
  await play(page, [
    { send: MD_ON + "| Item | Price |\r\n" },
    { expect: "buy\r\n", timeout: 10_000 },
    { send: "|---|---|\r\n| rope | 2 |\r\n" + MD_OFF },
  ], async () => {
    const log = page.getByRole("log");
    await expect(log).toContainText("| Item | Price |");
    const input = page.locator("#connect-input");
    await input.fill("buy");
    await input.press("Enter");
    await expect(log.getByRole("cell", { name: "rope" })).toBeVisible();
    await expect(log.getByRole("columnheader", { name: "Item" })).toBeVisible();
    await expect(log.getByText("Item")).toHaveCount(1);
    await expect(log).not.toContainText("| Item | Price |");
  });
});

test("adds no block for messages that draw nothing, and keeps a mark for the first block drawn", async ({ page }) => {
  const empty = MD_ON + "```\r\n" + MD_OFF;
  await play(page, [
    { send: empty + empty + empty + mdOn("mark=ok") + "```\r\n" },
    { wait: 100 },
    { send: "anvil\r\n```\r\n" + MD_OFF },
  ], async () => {
    const output = page.locator("#connect-output");
    await expect(output.locator(".md-code-line")).toHaveText("anvil");
    const blocks = output.locator(".md-block");
    await expect(blocks).toHaveCount(1);
    await expect(blocks.getByRole("img", { name: "Status: ok" })).toBeVisible();
  });
});

test("keeps a mark changed before the message drew its first block", async ({ page }) => {
  await play(page, [
    { send: mdOn("id=job:mark=busy") + "```\r\n" },
    { wait: 100 },
    { send: mdChange("id=job:mark=ok") },
    { wait: 100 },
    { send: "anvil\r\n```\r\n" + MD_OFF },
  ], async () => {
    const output = page.locator("#connect-output");
    await expect(output.locator(".md-code-line")).toHaveText("anvil");
    const block = output.locator(".md-block");
    await expect(block).toHaveCount(1);
    await expect(block).toHaveAttribute("data-mark", "ok");
    await expect(block.getByRole("img", { name: "Status: ok" })).toBeVisible();
    await expect(output.getByRole("img", { name: "Status: busy" })).toHaveCount(0);
  });
});

test("drops a mark taken away before the message drew its first block", async ({ page }) => {
  await play(page, [
    { send: mdOn("id=job:mark=busy") + "```\r\n" },
    { wait: 100 },
    { send: mdChange("id=job:mark=none") },
    { wait: 100 },
    { send: "anvil\r\n```\r\n" + MD_OFF },
  ], async () => {
    const output = page.locator("#connect-output");
    await expect(output.locator(".md-code-line")).toHaveText("anvil");
    const block = output.locator(".md-block");
    await expect(block).toHaveCount(1);
    await expect(block).not.toHaveAttribute("data-mark");
    await expect(output.locator(".md-mark")).toHaveCount(0);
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

test("changes a mark without redrawing the message", async ({ page }) => {
  await play(page, [
    { send: mdOn("id=job:mark=busy") + "You start work on the blade.\r\n" + MD_OFF },
    // The change waits for the test to have seen the first mark.
    { expect: "next\r\n", timeout: 10_000 },
    { send: mdChange("id=job:mark=error") },
  ], async () => {
    const log = page.getByRole("log");
    await expect(log.getByRole("img", { name: "Status: busy" })).toBeVisible();
    const block = log.locator(".md-block");
    const before = await block.elementHandle();
    const text = await block.textContent();
    const input = page.locator("#connect-input");
    await input.fill("next");
    await input.press("Enter");
    await expect(log.getByRole("img", { name: "Status: error" })).toBeVisible();
    await expect(log.getByRole("img", { name: "Status: busy" })).toHaveCount(0);
    await expect(log.locator(".md-mark")).toHaveCount(1);
    await expect(block).toHaveAttribute("data-mark", "error");
    await expect(log.locator(".md-mark")).toHaveAttribute("title", "error");
    const after = await block.elementHandle();
    expect(await page.evaluate(([a, b]) => a === b, [before, after])).toBe(true);
    expect(await block.textContent()).toBe(text);
  });
});

test("ticks a task when the game says so, and not when it is clicked", async ({ page }) => {
  const message = mdOn("id=c") + "- [ ] feed the cat\r\n- [ ] water the plants\r\n" + MD_OFF + mdChange("id=c:check=1");
  await play(page, [{ send: message }], async (stub) => {
    const log = page.getByRole("log");
    const boxes = log.locator(".md-box");
    await expect(boxes.nth(0)).toHaveAttribute("aria-label", "done");
    await expect(boxes.nth(0)).toHaveAttribute("data-state", "done");
    await expect(boxes.nth(1)).toHaveAttribute("aria-label", "not done");
    await expect(page.locator("#connect-announce")).toHaveText("Task done: feed the cat");
    await expect(log.locator("#connect-announce")).toHaveCount(0);

    const before = stub.received().length;
    await boxes.nth(1).click();
    // A line typed after the click reaches the game with nothing ahead of it.
    const input = page.locator("#connect-input");
    await input.fill("look");
    await input.press("Enter");
    await expect.poll(() => stub.received().length).toBe(before + "look\r\n".length);
    await expect(boxes.nth(1)).toHaveAttribute("aria-label", "not done");
    await expect(boxes.nth(1)).toHaveAttribute("data-state", "open");
  });
});

test("announces a task only when its state changes", async ({ page }) => {
  const message = mdOn("id=c") + "- [ ] feed the cat\r\n" + MD_OFF + mdChange("id=c:check=1");
  await play(page, [{ send: message }, { expect: "again\r\n" }, { send: mdChange("id=c:check=1") + "the end\r\n" }], async () => {
    const announcer = page.locator("#connect-announce");
    await expect(announcer).toHaveText("Task done: feed the cat");
    await announcer.evaluate((el) => {
      el.textContent = "";
    });
    const input = page.locator("#connect-input");
    await input.fill("again");
    await input.press("Enter");
    await expect(page.locator("#connect-output")).toContainText("the end");
    await expect(announcer).toHaveText("");
    await expect(page.getByRole("log").locator(".md-box")).toHaveAttribute("data-state", "done");
  });
});

test("joins marks that follow one another, and breaks the line at anything else", async ({ page }) => {
  const message =
    mdOn("mark=info") + "Tam tells you: the forge is free.\r\n" + MD_OFF +
    mdOn("mark=busy") + "You start work on the blade.\r\n" + MD_OFF +
    mdOn("mark=ff8800") + "The coals glow.\r\n" + MD_OFF +
    "A crow lands on the roof.\r\n" +
    mdOn("mark=ok") + "The blade is done.\r\n" + MD_OFF;
  await play(page, [{ send: message }], async () => {
    const output = page.locator("#connect-output");
    await expect(output).toContainText("The blade is done.");
    const marked = output.locator(".md-block[data-mark]");
    await expect(marked).toHaveCount(4);
    await expect(output.locator(".md-block[data-mark] + .md-block[data-mark]")).toHaveText([
      "You start work on the blade.",
      "The coals glow.",
    ]);
    expect(await marked.nth(1).evaluate((el) => getComputedStyle(el, "::before").content)).not.toBe("none");
    expect(await marked.nth(3).evaluate((el) => el.matches(".md-block[data-mark] + .md-block[data-mark]"))).toBe(false);
    // A colour the game chose is named only as a mark.
    await expect(marked.nth(2)).toHaveAttribute("data-mark", "custom");
    expect(await marked.nth(2).evaluate((el) => el.style.getPropertyValue("--mark"))).toBe("#ff8800");
    await expect(marked.nth(2).getByRole("img", { name: "Status: marked" })).toHaveCount(1);
  });
});

test("ignores changes for messages it does not show", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  const plain = Array.from({ length: 5200 }, (_, i) => `later line ${i + 1}\r\n`);
  const frames: StubStep[] = [{ send: mdOn("id=old") + "The old news.\r\n" + MD_OFF }];
  for (let i = 0; i < plain.length; i += 400) frames.push({ send: plain.slice(i, i + 400).join("") });
  frames.push({ send: mdOn("id=c") + "- [ ] feed the cat\r\n" + MD_OFF });
  frames.push({ send: mdChange("id=nope:mark=ok") + mdChange("id=c:check=9") + mdChange("id=old:mark=ok") + "the end\r\n" });
  await play(page, frames, async () => {
    const output = page.locator("#connect-output");
    await expect(output).toContainText("the end");
    await expect(output).not.toContainText("The old news.");
    await expect(output.locator(".md-mark")).toHaveCount(0);
    await expect(output.locator(".md-box")).toHaveAttribute("aria-label", "not done");
    expect(errors).toEqual([]);
  });
});

test("never shifts text when a mark arrives", async ({ page }) => {
  await play(page, [
    { send: "A plain line.\r\n" },
    { expect: "go\r\n", timeout: 10_000 },
    { send: mdOn("mark=ok") + "The blade is done.\r\n" + MD_OFF + "Another plain line.\r\n" },
  ], async () => {
    const output = page.locator("#connect-output");
    const left = (text: string) => output.locator(".term-line, .md-body", { hasText: text }).evaluate((el) => el.getBoundingClientRect().x);
    await expect(output).toContainText("A plain line.");
    const before = await left("A plain line.");
    const input = page.locator("#connect-input");
    await input.fill("go");
    await input.press("Enter");
    await expect(output.getByRole("img", { name: "Status: ok" })).toBeVisible();
    await expect(output).toContainText("Another plain line.");
    expect(await left("A plain line.")).toBe(before);
    expect(await left("The blade is done.")).toBe(before);
    expect(await left("Another plain line.")).toBe(before);
  });
});

test("gives marks roles and names, and keeps busy still for reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await play(page, [{ send: mdOn("id=job:mark=busy") + "Work goes on.\r\n" + MD_OFF }], async () => {
    const log = page.getByRole("log");
    await expect(page.locator("#connect-output")).toHaveAttribute("role", "log");
    const mark = log.getByRole("img", { name: "Status: busy" });
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute("title", "busy");
    expect(await mark.textContent()).toBe("");
    await expect(page.getByRole("status").and(page.locator("#connect-announce"))).toHaveCount(1);
    const animation = () => mark.evaluate((el) => getComputedStyle(el).animationName);
    expect(await animation()).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await animation()).not.toBe("none");
  });
});
