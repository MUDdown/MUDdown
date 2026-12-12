import { linksScript, MD_OFF, MD_ON, osc8, startTelnetStub } from "@muddown/harness";
import type { StubStep, TelnetStub } from "@muddown/harness";
import { LINK_FEATURES } from "@muddown/client";
import type { Page } from "@playwright/test";
import { FIXTURE_WORLD } from "../fixture-world.js";
import { expect, test, useBrowserServer } from "./fixtures.js";

// The site layout calls /auth/me on every page.
useBrowserServer({ worldDir: FIXTURE_WORLD });

/** What /connect must answer for each link variable: everything but gmcp: links. */
const EXPECTED = Object.fromEntries(LINK_FEATURES.map((name) => [name, name === "OSC_HYPERLINKS_GMCP" ? "0" : "1"] as const));

/** Opens /connect, connects to a stub playing `steps` after the link negotiation, runs `body`, and stops the stub. */
async function play(page: Page, steps: StubStep[], body: (stub: TelnetStub) => Promise<void>): Promise<void> {
  const stub = await startTelnetStub({ script: linksScript(steps, EXPECTED) });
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

/** Everything the stub has received on its latest connection, as text. */
const received = (stub: TelnetStub): string => Buffer.from(stub.received()).toString("latin1");

/** How many times the stub has received `line` followed by a line end. */
const times = (stub: TelnetStub, line: string): number => received(stub).split(`${line}\r\n`).length - 1;

/** Types a line and waits for the stub to have received it and nothing else since `before`. */
async function sendsNothingElse(page: Page, stub: TelnetStub, before: number): Promise<void> {
  const input = page.locator("#connect-input");
  await input.fill("marker");
  await input.press("Enter");
  await expect.poll(() => received(stub).length).toBe(before + "marker\r\n".length);
}

test("tells the game it takes every kind of link but gmcp:", async ({ page }) => {
  expect(Object.values(EXPECTED).filter((value) => value === "1")).toHaveLength(14);
  expect(EXPECTED.OSC_HYPERLINKS_GMCP).toBe("0");
  await play(page, [{ send: "ready\r\n" }], async () => {
    await expect(page.locator("#connect-output")).toContainText("ready");
  });
});

test("sends a link's command on a click, echoes it, and keeps it out of the input history", async ({ page }) => {
  await play(page, [{ send: "You see " + osc8("send:look", "a door") + ".\r\n" }], async (stub) => {
    const log = page.getByRole("log");
    await log.getByRole("link", { name: "a door" }).click();
    await expect.poll(() => times(stub, "look")).toBe(1);
    await expect(log.locator(".term-echo")).toHaveText("look");
    const input = page.locator("#connect-input");
    await input.focus();
    await input.press("ArrowUp");
    await expect(input).toHaveValue("");
  });
});

test("sends a link's command with Enter and with Space", async ({ page }) => {
  await play(page, [{ send: osc8("send:look", "look") + " or " + osc8("send:north", "north") + "\r\n" }], async (stub) => {
    const log = page.getByRole("log");
    await log.getByRole("link", { name: "look" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => times(stub, "look")).toBe(1);
    await log.getByRole("link", { name: "north" }).focus();
    await page.keyboard.press("Space");
    await expect.poll(() => times(stub, "north")).toBe(1);
    await expect(log.locator(".term-echo")).toHaveText(["look", "north"]);
  });
});

test("puts a prompt: link's text in the input line and sends nothing", async ({ page }) => {
  await play(page, [{ send: osc8("prompt:cast%20fireball", "a spell") + "\r\n" }], async (stub) => {
    const log = page.getByRole("log");
    const link = log.getByRole("link", { name: "a spell" });
    await expect(link).toBeVisible();
    const before = received(stub).length;
    await link.click();
    const input = page.locator("#connect-input");
    await expect(input).toHaveValue("cast fireball");
    await expect(input).toBeFocused();
    await expect(log.locator(".term-echo")).toHaveCount(0);
    await sendsNothingElse(page, stub, before);
  });
});

test("opens a web address in a new tab with no opener and no referrer", async ({ page }) => {
  await page.context().route("https://example.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<p>Elsewhere</p>" }),
  );
  await play(page, [{ send: osc8("https://example.com/?a=1", "the website") + "\r\n" }], async () => {
    const link = page.getByRole("log").getByRole("link", { name: "the website" });
    await expect(link).toBeVisible();
    const before = page.url();
    const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
    await popup.waitForLoadState();
    expect(popup.url()).toBe("https://example.com/?a=1");
    expect(await popup.evaluate(() => window.opener)).toBeNull();
    expect(await popup.evaluate(() => document.referrer)).toBe("");
    expect(page.url()).toBe(before);
    await popup.close();
  });
});

test("hands a mail address to the browser in a new tab and stays on the game", async ({ page }) => {
  await play(page, [{ send: osc8("mailto:keeper@example.com", "write to the keeper") + "\r\n" }], async (stub) => {
    const output = page.locator("#connect-output");
    const link = page.getByRole("log").getByRole("link", { name: "write to the keeper" });
    await expect(link).toBeVisible();
    // Mail requests anywhere in the browser, and those the game page made in its own frames.
    const anywhere: string[] = [];
    const inGame: string[] = [];
    page.context().on("request", (request) => {
      if (request.url().startsWith("mailto:")) anywhere.push(request.url());
    });
    page.on("request", (request) => {
      if (request.url().startsWith("mailto:")) inGame.push(request.url());
    });
    const before = page.url();
    const sent = received(stub).length;
    await link.click();
    // Headless Chromium gives a popup that only hands off a mail address no page, so the request shows the hand-off.
    await expect.poll(() => anywhere).toEqual(["mailto:keeper%40example.com"]);
    expect(inGame).toEqual([]);
    expect(page.url()).toBe(before);
    await expect(output.locator("a")).toHaveCount(0);
    // The connection is still open: a typed line reaches the game.
    await sendsNothingElse(page, stub, sent);
  });
});

test("works a Markdown link like an OSC 8 one, and underlines only the Markdown link", async ({ page }) => {
  const message = MD_ON + '[look](<send:look> "Look around")\r\n' + MD_OFF + "The " + osc8("send:north", "north road") + " is plain.\r\n";
  await play(page, [{ send: message }], async (stub) => {
    const log = page.getByRole("log");
    const markdown = log.getByRole("link", { name: "look" });
    const plain = log.getByRole("link", { name: "north road" });
    await expect(plain).toBeVisible();
    await expect(markdown).toHaveAccessibleDescription("Look around");
    expect(await markdown.evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain("underline");
    const looks = await plain.evaluate((el) => {
      const line = el.closest(".term-line");
      if (!line) throw new Error("no line");
      const of = (element: Element) => {
        const style = getComputedStyle(element);
        return { color: style.color, decoration: style.textDecorationLine };
      };
      return { link: of(el), line: of(line) };
    });
    expect(looks.link).toEqual(looks.line);
    await markdown.click();
    await expect.poll(() => times(stub, "look")).toBe(1);
    await plain.click();
    await expect.poll(() => times(stub, "north")).toBe(1);
  });
});

test("sends the command of the link in a task's text when its box is clicked", async ({ page }) => {
  const message = MD_ON + "- [ ] [open the gate](<send:open gate>) before dark\r\n" + MD_OFF;
  await play(page, [{ send: message }], async (stub) => {
    const box = page.getByRole("log").locator(".md-box");
    await expect(box).toBeVisible();
    await box.click();
    await expect.poll(() => times(stub, "open gate")).toBe(1);
    await expect(page.getByRole("log").locator(".term-echo")).toHaveText("open gate");
  });
});

test("names a link by its text and describes what it does", async ({ page }) => {
  await play(page, [{ send: osc8("send:look", "a door") + "\r\n" }], async () => {
    const link = page.getByRole("log").getByRole("link", { name: "a door" });
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAccessibleDescription("Send: look");
  });
});

test("shows a tooltip for a resting pointer and for keyboard focus, and hides it with Escape", async ({ page }) => {
  const message = osc8("send:look", "a door") + " and " + osc8("send:look", "a gate", { tooltip: "<img src=x onerror=alert(1)>" }) + "\r\n";
  await play(page, [{ send: message }], async () => {
    const log = page.getByRole("log");
    const door = log.getByRole("link", { name: "a door" });
    const gate = log.getByRole("link", { name: "a gate" });
    const tooltip = page.getByRole("tooltip");
    await expect(door).toBeVisible();
    await expect(tooltip).toBeHidden();

    await door.hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("Send: look");
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();

    await gate.hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("<img src=x onerror=alert(1)>");
    await expect(page.locator("img[src=x]")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(tooltip).toBeHidden();

    await page.locator("#connect-output").focus();
    await page.keyboard.press("Tab");
    await expect(door).toBeFocused();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("Send: look");
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
  });
});

test("makes no link and no markup from a hostile message", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const message =
    osc8("javascript:alert(1)", "js text") + " " +
    osc8("data:text/html,<b>x</b>", "data text") + " " +
    osc8("cmd:drop all", "cmd text") + " " +
    osc8("telnet://example.com:23", "telnet text") + " " +
    osc8("send:a%0Ab", "two lines text") + " " +
    osc8("send:look", "<script>alert(1)</script>") + "\r\n" +
    MD_ON +
    "[md js](javascript:alert(1)) [md data](<data:text/html,x>) [md cmd](<cmd:drop all>) " +
    "[md telnet](<telnet://example.com>) [md two](<send:a%0Ab>)\r\n" +
    MD_OFF + "the end\r\n";
  await play(page, [{ send: message }], async () => {
    const output = page.locator("#connect-output");
    await expect(output).toContainText("the end");
    await expect(output.locator("a")).toHaveCount(0);
    await expect(output.locator("script")).toHaveCount(0);
    await expect(output.locator("img")).toHaveCount(0);
    const bad = await output.evaluate((root) =>
      [...root.querySelectorAll("*")].flatMap((el) =>
        [...el.attributes].filter((attr) => attr.name === "href" || attr.name.startsWith("on")).map((attr) => `${el.tagName} ${attr.name}`),
      ),
    );
    expect(bad).toEqual([]);
    for (const text of ["js text", "data text", "cmd text", "telnet text", "two lines text", "md js", "md data", "md cmd", "md telnet", "md two"]) {
      await expect(output).toContainText(text);
    }
    const links = page.getByRole("log").getByRole("link");
    await expect(links).toHaveCount(1);
    await expect(links).toHaveText("<script>alert(1)</script>");
    await expect(output.locator(".osc-link")).toHaveCount(1);
    expect(dialogs).toEqual([]);
  });
});
