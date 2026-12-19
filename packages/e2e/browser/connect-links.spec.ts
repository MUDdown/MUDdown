import { linksScript, MD_OFF, MD_ON, osc8, osc8Open, startTelnetStub } from "@muddown/harness";
import type { StubStep, TelnetStub } from "@muddown/harness";
import { LINK_FEATURES } from "@muddown/client";
import type { Locator, Page } from "@playwright/test";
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

test("sends a link's command once while Enter is held down", async ({ page }) => {
  await play(page, [{ send: osc8("send:look", "look") + "\r\n" }], async (stub) => {
    await page.getByRole("log").getByRole("link", { name: "look" }).focus();
    // A held key repeats: every keydown after the first has repeat set.
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect.poll(() => times(stub, "look")).toBe(1);
    await sendsNothingElse(page, stub, received(stub).length);
    expect(times(stub, "look")).toBe(1);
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

test("fills the input line once while Enter or Space is held on a prompt: link, and sends nothing", async ({ page }) => {
  await play(page, [{ send: osc8("prompt:cast%20fireball", "a spell") + "\r\n" }], async (stub) => {
    const link = page.getByRole("log").getByRole("link", { name: "a spell" });
    const input = page.locator("#connect-input");
    await expect(link).toBeVisible();
    const before = received(stub).length;
    for (const key of ["Enter", "Space"]) {
      await input.fill("");
      await link.focus();
      // The first keydown fills the line and focuses it; the repeats land on the input line.
      await page.keyboard.down(key);
      await expect(input).toBeFocused();
      await page.keyboard.down(key);
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      await expect(input).toHaveValue("cast fireball");
    }
    await input.press("End");
    await input.press("Backspace");
    await expect(input).toHaveValue("cast firebal");
    await sendsNothingElse(page, stub, before);
  });
});

test("sends nothing on a held Enter's repeats after a prompt: link when another key is let go first", async ({ page }) => {
  await play(page, [{ send: osc8("prompt:cast%20fireball", "a spell") + "\r\n" }], async (stub) => {
    const input = page.locator("#connect-input");
    await page.getByRole("log").getByRole("link", { name: "a spell" }).focus();
    const before = received(stub).length;
    await page.keyboard.down("Shift");
    await page.keyboard.down("Enter");
    await expect(input).toBeFocused();
    // Shift is let go on the input line while Enter is still held.
    await page.keyboard.up("Shift");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(input).toHaveValue("cast fireball");
    await sendsNothingElse(page, stub, before);
  });
});

test("sends nothing on a held Enter's repeats after a prompt: link when a modifier is pressed while it is held", async ({ page }) => {
  await play(page, [{ send: osc8("prompt:cast%20fireball", "a spell") + "\r\n" }], async (stub) => {
    const input = page.locator("#connect-input");
    await page.getByRole("log").getByRole("link", { name: "a spell" }).focus();
    const before = received(stub).length;
    await page.keyboard.down("Enter");
    await expect(input).toBeFocused();
    // Shift goes down on the input line while Enter is still held, and Enter keeps repeating.
    await page.keyboard.down("Shift");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Shift");
    await page.keyboard.up("Enter");
    await expect(input).toHaveValue("cast fireball");
    await sendsNothingElse(page, stub, before);
  });
});

test("types every repeat of a key held after a clicked prompt: link, once focus has left the input line", async ({ page }) => {
  await play(page, [{ send: osc8("prompt:cast%20fireball", "a spell") + "\r\n" }], async () => {
    const input = page.locator("#connect-input");
    await page.getByRole("log").getByRole("link", { name: "a spell" }).click();
    await expect(input).toHaveValue("cast fireball");
    await page.locator("#connect-output").focus();
    // A character typed in the output goes to the input line; its repeats follow it there.
    await page.keyboard.down("x");
    await expect(input).toBeFocused();
    await page.keyboard.down("x");
    await page.keyboard.down("x");
    await page.keyboard.up("x");
    await expect(input).toHaveValue("cast fireballxxx");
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
    await expect.poll(() => anywhere).toEqual(["mailto:keeper@example.com"]);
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

/** A link's computed look, and the colour of the first run inside it with a colour of its own. */
async function lookOf(link: Locator): Promise<{ color: string; background: string; weight: string; line: string; lineStyle: string; inner: string }> {
  return link.evaluate((el) => {
    const style = getComputedStyle(el);
    const run = el.querySelector("[class^='fg-'], [class*=' fg-']");
    const inner = run === null ? style : getComputedStyle(run);
    return {
      color: style.color, background: style.backgroundColor, weight: style.fontWeight,
      line: style.textDecorationLine, lineStyle: style.textDecorationStyle, inner: inner.color,
    };
  });
}

/** Where an element's box is; fails when it has none. */
async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("no box");
  return found;
}

const SWORD = { title: "A silver sword", menu: [{ Look: "send:look sword" }, "-", { Wield: "send:wield sword" }, { Target: "gmcp:X.Y" }] };

test("opens a link's menu with a right click, at the pointer, and runs the item chosen", async ({ page }) => {
  await play(page, [{ send: "You see " + osc8("send:look%20sword", "a sword", SWORD) + " here.\r\n" }], async (stub) => {
    const log = page.getByRole("log");
    const link = log.getByRole("link", { name: "a sword" });
    const menu = page.getByRole("menu");
    await expect(link).toHaveAttribute("aria-haspopup", "menu");
    await expect(menu).toBeHidden();

    await link.click({ button: "right", position: { x: 3, y: 3 } });
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAccessibleName("A silver sword");
    await expect(menu).toContainText("A silver sword");
    await expect(menu.getByRole("menuitem")).toHaveCount(3);
    await expect(menu.getByRole("menuitem", { disabled: false })).toHaveCount(2);
    await expect(menu.getByRole("menuitem", { name: "Look", exact: true, disabled: false })).toHaveAccessibleDescription("Send: look sword");
    await expect(menu.getByRole("menuitem", { name: "Wield", exact: true, disabled: false })).toHaveAccessibleDescription("Send: wield sword");
    await expect(menu.getByRole("menuitem", { name: "Target", exact: true, disabled: true })).toHaveCount(1);
    await expect(menu.getByRole("separator")).toHaveCount(1);
    const [at, opened] = [await box(link), await box(menu)];
    expect(Math.abs(opened.x - (at.x + 3))).toBeLessThan(2);
    expect(Math.abs(opened.y - (at.y + 3))).toBeLessThan(2);

    await menu.getByRole("menuitem", { name: "Wield", exact: true }).click();
    await expect.poll(() => times(stub, "wield sword")).toBe(1);
    await expect(menu).toBeHidden();
    await link.click();
    await expect.poll(() => times(stub, "look sword")).toBe(1);
    expect(times(stub, "wield sword")).toBe(1);
  });
});

test("opens a link's menu from the keyboard at the link, moves with arrows, chooses with Enter, closes with Escape", async ({ page }) => {
  await play(page, [{ send: "You see " + osc8("send:look%20sword", "a sword", SWORD) + " here.\r\n" }], async (stub) => {
    const link = page.getByRole("log").getByRole("link", { name: "a sword" });
    const menu = page.getByRole("menu");
    const look = menu.getByRole("menuitem", { name: "Look", exact: true });
    const wield = menu.getByRole("menuitem", { name: "Wield", exact: true });
    await link.focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu).toBeVisible();
    await expect(look).toBeFocused();
    const [at, opened] = [await box(link), await box(menu)];
    expect(Math.abs(opened.x - at.x)).toBeLessThan(2);
    expect(opened.y).toBeGreaterThanOrEqual(at.y + at.height - 1);
    await page.keyboard.press("ArrowDown");
    await expect(wield).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(link).toBeFocused();
    expect(times(stub, "wield sword")).toBe(0);

    await page.keyboard.press("ContextMenu");
    await expect(look).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(() => times(stub, "wield sword")).toBe(1);
    await expect(menu).toBeHidden();
    await expect(link).toBeFocused();
    expect(times(stub, "look sword")).toBe(0);
  });
});

test("keeps every item of a long menu reachable by keyboard in a short window", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 300 });
  const menu = Array.from({ length: 64 }, (_, i) => ({ [`Item ${i + 1}`]: `send:item ${i + 1}` }));
  await play(page, [{ send: osc8("send:look", "a shelf", { menu }) + "\r\n" }], async () => {
    const link = page.getByRole("log").getByRole("link", { name: "a shelf" });
    const opened = page.getByRole("menu");
    const first = opened.getByRole("menuitem", { name: "Item 1", exact: true });
    const last = opened.getByRole("menuitem", { name: "Item 64", exact: true });
    await link.focus();
    await page.keyboard.press("Shift+F10");
    await expect(opened).toBeVisible();
    await expect(first).toBeFocused();
    const shown = await box(opened);
    expect(shown.y).toBeGreaterThanOrEqual(0);
    expect(shown.y + shown.height).toBeLessThanOrEqual(300);

    await page.keyboard.press("ArrowUp");
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Home");
    await expect(first).toBeFocused();
    await expect(first).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("End");
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
  });
});

test("leaves the browser's own menu alone outside a link", async ({ page }) => {
  await play(page, [{ send: "Plain words and " + osc8("send:look%20sword", "a sword", SWORD) + "\r\n" }], async () => {
    const output = page.locator("#connect-output");
    await expect(page.getByRole("log").getByRole("link", { name: "a sword" })).toBeVisible();
    await page.evaluate(() =>
      document.addEventListener("contextmenu", (e) => {
        document.body.dataset.prevented = String(e.defaultPrevented);
      }),
    );
    await output.locator(".term-line").first().click({ button: "right", position: { x: 2, y: 2 } });
    await expect(page.locator("body")).toHaveAttribute("data-prevented", "false");
    await expect(page.getByRole("menu")).toBeHidden();
  });
});

test("opens a local: link's menu on a plain click and shows its labels as plain text", async ({ page }) => {
  await play(page, [{ send: osc8("local:chest", "a chest", { menu: [{ "<b>x</b>": "send:open chest" }] }) + "\r\n" }], async (stub) => {
    const chest = page.getByRole("log").getByRole("button", { name: "a chest" });
    const menu = page.getByRole("menu");
    await chest.click();
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAccessibleName("a chest");
    const item = menu.getByRole("menuitem", { name: "<b>x</b>", exact: true });
    await expect(item).toHaveCount(1);
    await expect(menu.locator("b")).toHaveCount(0);
    await item.click();
    await expect.poll(() => times(stub, "open chest")).toBe(1);
  });
});

test("opens a local: link's menu once while Enter is held down, and chooses nothing in it", async ({ page }) => {
  await play(page, [{ send: osc8("local:chest", "a chest", { menu: [{ Open: "send:open chest" }] }) + "\r\n" }], async (stub) => {
    const menu = page.getByRole("menu");
    const open = menu.getByRole("menuitem", { name: "Open", exact: true });
    await page.getByRole("log").getByRole("button", { name: "a chest" }).focus();
    // The first keydown opens the menu and focuses its first item; the repeats land on that item.
    await page.keyboard.down("Enter");
    await expect(open).toBeFocused();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(menu).toBeVisible();
    await expect(open).toBeFocused();
    expect(times(stub, "open chest")).toBe(0);
    await page.keyboard.press("Enter");
    await expect.poll(() => times(stub, "open chest")).toBe(1);
  });
});

test("opens a link's menu with a long press on a touch screen", async ({ page }) => {
  await play(page, [{ send: osc8("send:look%20sword", "a sword", SWORD) + "\r\n" }], async (stub) => {
    const link = page.getByRole("log").getByRole("link", { name: "a sword" });
    const menu = page.getByRole("menu");
    const at = await box(link);
    const touch = { pointerType: "touch", isPrimary: true, button: 0, clientX: at.x + 2, clientY: at.y + 2 };
    await link.dispatchEvent("pointerdown", touch);
    await expect(menu).toBeVisible();
    await link.dispatchEvent("pointerup", touch);
    await link.dispatchEvent("click", { clientX: at.x + 2, clientY: at.y + 2 });
    await menu.getByRole("menuitem", { name: "Wield", exact: true }).click();
    await expect.poll(() => times(stub, "wield sword")).toBe(1);
    expect(times(stub, "look sword")).toBe(0);
  });
});

test("draws a link's style over the text's own colour", async ({ page }) => {
  const style = { style: { color: "#ff6600", bold: true, underline: "dotted" } };
  await play(page, [{ send: osc8("send:look", "\x1b[32mgreen\x1b[0m lamp", style) + "\r\n" }], async () => {
    const link = page.getByRole("log").getByRole("link", { name: "green lamp" });
    await expect(link).toBeVisible();
    const look = await lookOf(link);
    expect(look.color).toBe("rgb(255, 102, 0)");
    expect(look.inner).toBe("rgb(255, 102, 0)");
    expect(look.weight).toBe("700");
    expect(look.line).toContain("underline");
    expect(look.lineStyle).toBe("dotted");
  });
});

test("draws a link's hover, press, visited and focus states", async ({ page }) => {
  const states = { style: { color: "#0000ff", hover: { color: "#ff0000" }, active: { color: "#ffff00" }, visited: { color: "#800080" } } };
  const focused = { style: { focus: { color: "#00ff00" } } };
  const message = osc8("send:look", "a lamp", states) + " " + osc8("send:north", "north", focused) + " " + osc8("send:south", "south") + "\r\n";
  await play(page, [{ send: message }], async (stub) => {
    const log = page.getByRole("log");
    const lamp = log.getByRole("link", { name: "a lamp" });
    const color = async (link: Locator) => (await lookOf(link)).color;
    await expect(lamp).toBeVisible();
    expect(await color(lamp)).toBe("rgb(0, 0, 255)");
    await lamp.hover();
    await expect.poll(() => color(lamp)).toBe("rgb(255, 0, 0)");
    await page.mouse.down();
    await expect.poll(() => color(lamp)).toBe("rgb(255, 255, 0)");
    await page.mouse.move(0, 0);
    await page.mouse.up();
    await expect.poll(() => color(lamp)).toBe("rgb(0, 0, 255)");
    await lamp.click();
    await expect.poll(() => times(stub, "look")).toBe(1);
    await expect.poll(() => color(lamp)).toBe("rgb(255, 0, 0)");
    await page.mouse.move(0, 0);
    await expect.poll(() => color(lamp)).toBe("rgb(128, 0, 128)");

    const north = log.getByRole("link", { name: "north" });
    const south = log.getByRole("link", { name: "south" });
    await lamp.focus();
    await page.keyboard.press("Tab");
    await expect(north).toBeFocused();
    await expect.poll(() => color(north)).toBe("rgb(0, 255, 0)");
    expect(await north.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
    await page.keyboard.press("Tab");
    await expect(south).toBeFocused();
    await expect.poll(() => color(north)).not.toBe("rgb(0, 255, 0)");
    expect(await south.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
  });
});

test("hides a spoiler's text from sight and from assistive technology until the first click", async ({ page }) => {
  await play(page, [{ send: "The answer: " + osc8("send:pull%20lever", "pull the \x1b[31mred\x1b[0m lever", { spoiler: true }) + "\r\n" }], async (stub) => {
    const log = page.getByRole("log");
    const cover = log.getByRole("button");
    await expect(cover).toHaveCount(1);
    await expect(cover).toHaveAccessibleDescription("Click to reveal");
    expect(await log.ariaSnapshot()).not.toContain("lever");
    const hidden = await lookOf(cover);
    expect(hidden.color).toBe(hidden.background);
    expect(hidden.inner).toBe(hidden.background);
    expect(hidden.background).not.toBe(await page.locator("#connect-output").evaluate((el) => getComputedStyle(el).backgroundColor));

    const before = received(stub).length;
    await cover.click();
    const link = log.getByRole("link", { name: "pull the red lever" });
    await expect(link).toHaveCount(1);
    await expect(log.getByRole("button")).toHaveCount(0);
    const shown = await lookOf(link);
    expect(shown.color).not.toBe(shown.background);
    await sendsNothingElse(page, stub, before);
    await link.click();
    await expect.poll(() => times(stub, "pull lever")).toBe(1);
  });
});

test("does nothing on a disabled link but still shows its tooltip", async ({ page }) => {
  await play(page, [{ send: osc8("send:open%20vault", "the vault", { disabled: true, tooltip: "Needs a brass key" }) + "\r\n" }], async (stub) => {
    const link = page.getByRole("log").getByRole("link", { name: "the vault" });
    await expect(link).toHaveAttribute("aria-disabled", "true");
    const before = received(stub).length;
    await link.click({ force: true });
    await sendsNothingElse(page, stub, before);
    await link.hover({ force: true });
    await expect(page.getByRole("tooltip")).toHaveText("Needs a brass key");
  });
});

test("keeps a radio group and a checkbox, and tells the game each new state", async ({ page }) => {
  const message =
    osc8("send:stance%20defensive", "defensive", { selection: { group: "stance", value: "defensive", selected: true } }) + " " +
    osc8("send:stance%20aggressive", "aggressive", { selection: { group: "stance", value: "aggressive" } }) + " " +
    osc8("send:hints", "combat hints", { selection: { group: "prefs", value: "hints", exclusive: false } }) + "\r\n";
  await play(page, [{ send: message }], async (stub) => {
    const log = page.getByRole("log");
    const defensive = log.getByRole("radio", { name: "defensive" });
    const aggressive = log.getByRole("radio", { name: "aggressive" });
    const hints = log.getByRole("checkbox", { name: "combat hints" });
    await expect(defensive).toBeChecked();
    await expect(aggressive).not.toBeChecked();
    await aggressive.click();
    await expect.poll(() => times(stub, "stance aggressive?selected=true")).toBe(1);
    await expect(aggressive).toBeChecked();
    await expect(defensive).not.toBeChecked();

    await expect(hints).not.toBeChecked();
    await hints.click();
    await expect.poll(() => times(stub, "hints?selected=true")).toBe(1);
    await expect(hints).toBeChecked();
    await hints.click();
    await expect.poll(() => times(stub, "hints?selected=false")).toBe(1);
    await expect(hints).not.toBeChecked();
  });
});

const IAC_GA = Uint8Array.from([255, 249]);
const HINT = { visibility: { action: "conceal", expire: { prompt: true } } };

/** The link drawing `text`, found by its text whether or not it is hidden from assistive technology. */
const linkNamed = (page: Page, text: string): Locator =>
  page.locator("#connect-output .osc-link").filter({ hasText: new RegExp(`^${text}$`) });

/** Records each text `#connect-announce` is given from now on. */
async function recordAnnouncements(page: Page): Promise<void> {
  await page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { announced: said });
    const announce = document.getElementById("connect-announce");
    if (!announce) throw new Error("no #connect-announce");
    new MutationObserver(() => {
      if (announce.textContent) said.push(announce.textContent);
    }).observe(announce, { childList: true, characterData: true, subtree: true });
  });
}

const announced = (page: Page): Promise<unknown> => page.evaluate(() => Reflect.get(window, "announced"));

/** That a link is hidden: out of sight but keeping its space, out of the accessibility tree and out of the Tab order. */
async function expectHidden(link: Locator): Promise<void> {
  await expect(link).toHaveCount(1);
  await expect(link).toBeHidden();
  await expect(link).toHaveCSS("visibility", "hidden");
  await expect(link).toHaveAttribute("aria-hidden", "true");
  await expect(link).not.toHaveAttribute("tabindex");
}

test("hides a hint at the prompt after the one that ends its output, keeping its space", async ({ page }) => {
  await play(page, [
    { send: "Try " + osc8("send:look", "looking", HINT) + " at \x1b[33mthe gate\x1b[0m.\r\n> " },
    { send: IAC_GA },
    { expect: "wait\r\n" },
    { send: "The wind blows.\r\n> " },
    { send: IAC_GA },
  ], async () => {
    const output = page.locator("#connect-output");
    const hint = linkNamed(page, "looking");
    const after = output.getByText("the gate", { exact: true });
    await expect(output.locator(".term-prompt")).toHaveCount(1);
    await expect(hint).toBeVisible();
    const before = await box(after);
    const input = page.locator("#connect-input");
    await input.fill("wait");
    await input.press("Enter");
    await expect(output).toContainText("The wind blows.");
    await expectHidden(hint);
    expect(await box(after)).toEqual(before);
  });
});

test("shows a reveal link after its delay and announces its text", async ({ page }) => {
  await play(page, [
    { send: "Say ready.\r\n" },
    { expect: "ready\r\n" },
    { send: "A " + osc8("send:north", "hidden path", { visibility: { action: "reveal", delay: 300 } }) + " opens.\r\n" },
  ], async () => {
    // How the link looked when it was first drawn, recorded as it arrives.
    await page.evaluate(() => {
      const output = document.getElementById("connect-output");
      if (!output) throw new Error("no output");
      new MutationObserver((_, observer) => {
        const link = output.querySelector<HTMLElement>(".osc-link");
        if (!link) return;
        Object.assign(window, { firstLook: { visibility: getComputedStyle(link).visibility, ariaHidden: link.getAttribute("aria-hidden") } });
        observer.disconnect();
      }).observe(output, { childList: true, subtree: true });
    });
    await recordAnnouncements(page);
    const input = page.locator("#connect-input");
    await expect(page.locator("#connect-output")).toContainText("Say ready.");
    await input.fill("ready");
    await input.press("Enter");
    const link = page.getByRole("log").getByRole("link", { name: "hidden path" });
    await expect(link).toBeVisible();
    expect(await page.evaluate(() => Reflect.get(window, "firstLook"))).toEqual({ visibility: "hidden", ariaHidden: "true" });
    await expect(page.locator("#connect-announce")).toHaveText("hidden path");
    expect(await announced(page)).toEqual(["hidden path"]);
  });
});

test("shows a hidden spoiler still covered, and announces it without its text", async ({ page }) => {
  await play(page, [
    { send: "Say ready.\r\n" },
    { expect: "ready\r\n" },
    { send: "The answer: " + osc8("send:pull%20lever", "pull the lever", { spoiler: true, visibility: { action: "reveal", delay: 300 } }) + "\r\n" },
  ], async (stub) => {
    await recordAnnouncements(page);
    const input = page.locator("#connect-input");
    await expect(page.locator("#connect-output")).toContainText("Say ready.");
    await input.fill("ready");
    await input.press("Enter");
    const log = page.getByRole("log");
    const cover = log.getByRole("button", { name: "Hidden text" });
    await expect(cover).toBeVisible();
    await expect(cover.locator(".osc-cover")).toHaveAttribute("aria-hidden", "true");
    expect(await log.ariaSnapshot()).not.toContain("lever");
    await expect(page.locator("#connect-announce")).toHaveText("Hidden text");
    expect(await announced(page)).toEqual(["Hidden text"]);
    await cover.click();
    await log.getByRole("link", { name: "pull the lever" }).click();
    await expect.poll(() => times(stub, "pull lever")).toBe(1);
  });
});

test("removes a dismissed line of terminal text, and a dismissed item of a Markdown list", async ({ page }) => {
  const dismiss = (key: string) => osc8(`local:${key}`, "dismiss", { visibility: { action: "conceal", wholeline: true } });
  const message =
    "A notice. " + dismiss("notice") + "\r\nThe road goes on.\r\n" +
    MD_ON + "- feed the goats\r\n- mend the fence " + dismiss("fence") + "\r\n" + MD_OFF;
  await play(page, [{ send: message }], async () => {
    const output = page.locator("#connect-output");
    const dismissers = page.getByRole("log").getByRole("button", { name: "dismiss" });
    await expect(dismissers).toHaveCount(2);
    await dismissers.first().click();
    await expect(output).not.toContainText("A notice.");
    await expect(output).toContainText("The road goes on.");
    await expect(output.locator("li")).toHaveCount(2);
    await dismissers.click();
    await expect(output.locator("li")).toHaveText(["feed the goats"]);
    await expect(output).not.toContainText("mend the fence");
    await expect(output).toContainText("The road goes on.");
  });
});

test("announces hints that hide at one prompt once, by how many", async ({ page }) => {
  const message = osc8("send:north", "north", HINT) + " " + osc8("send:south", "south", HINT) + " " + osc8("send:east", "east", HINT) + "\r\n> ";
  await play(page, [
    { send: message },
    { send: IAC_GA },
    { expect: "wait\r\n" },
    { send: "Time passes.\r\n> " },
    { send: IAC_GA },
  ], async () => {
    const output = page.locator("#connect-output");
    await expect(output.locator(".term-prompt")).toHaveCount(1);
    await expect(page.getByRole("log").getByRole("link")).toHaveCount(3);
    await recordAnnouncements(page);
    const input = page.locator("#connect-input");
    await input.fill("wait");
    await input.press("Enter");
    await expect(output).toContainText("Time passes.");
    for (const name of ["north", "south", "east"]) await expectHidden(linkNamed(page, name));
    await expect(page.locator("#connect-announce")).toHaveText("3 links hidden");
    expect(await announced(page)).toEqual(["3 links hidden"]);
  });
});

test("leaves a hidden link out of the Tab order", async ({ page }) => {
  const message =
    osc8("send:west", "west") + " " +
    osc8("send:up", "a ladder", { visibility: { action: "reveal", delay: 600000 } }) + " " +
    osc8("send:east", "east") + "\r\n";
  await play(page, [{ send: message }], async () => {
    const log = page.getByRole("log");
    const west = log.getByRole("link", { name: "west" });
    const east = log.getByRole("link", { name: "east" });
    await expect(east).toBeVisible();
    await expectHidden(linkNamed(page, "a ladder"));
    await west.focus();
    await page.keyboard.press("Tab");
    await expect(east).toBeFocused();
  });
});

test("keeps focus on a link in a prompt when the game finishes the line", async ({ page }) => {
  await play(page, [
    { send: "Go " + osc8("send:north", "north") + " or " + osc8("send:south", "south") },
    { wait: 1500 },
    { send: " today.\r\n" },
  ], async () => {
    const output = page.locator("#connect-output");
    const log = page.getByRole("log");
    const prompt = output.locator(".term-prompt");
    await expect(prompt.getByRole("link", { name: "south" })).toBeVisible();
    await page.locator("#connect-input").focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    // The link focused is the prompt's own: the game has not finished the line yet.
    await expect(prompt.getByRole("link", { name: "north" })).toBeFocused();
    await page.evaluate(() => Reflect.set(window, "promptLink", document.activeElement));
    await expect(output).toContainText("Go north or south today.");
    await expect(prompt).toHaveCount(0);
    expect(await page.evaluate(() => {
      const old = Reflect.get(window, "promptLink");
      return old instanceof Element && !old.isConnected;
    })).toBe(true);
    await expect(log.getByRole("link", { name: "north" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(log.getByRole("link", { name: "south" })).toBeFocused();
  });
});

test("times a reveal link from its first drawing when the game finishes its line later", async ({ page }) => {
  await play(page, [
    { send: "A " + osc8("send:north", "hidden path", { visibility: { action: "reveal", delay: 3000 } }) },
    { wait: 600 },
    { send: " opens.\r\n" },
  ], async () => {
    const output = page.locator("#connect-output");
    const link = linkNamed(page, "hidden path");
    // First drawn as a prompt, then redrawn as the finished line.
    await expect(output.locator(".term-prompt")).toHaveCount(1);
    await expect(output).toContainText("A hidden path opens.");
    await expect(output.locator(".term-prompt")).toHaveCount(0);
    // Redrawing the line does not show the link early: it still waits out its delay from the first drawing.
    await expectHidden(link);
    await expect(page.getByRole("log").getByRole("link", { name: "hidden path" })).toBeVisible({ timeout: 5000 });
  });
});

test("hides an input hint when the player sends a line from the input line, not when a link sends one", async ({ page }) => {
  const message = osc8("send:look", "look", { visibility: { action: "conceal", expire: { input: true } } }) + " or " + osc8("send:north", "north") + "\r\n";
  await play(page, [{ send: message }], async (stub) => {
    const hint = linkNamed(page, "look");
    await page.getByRole("log").getByRole("link", { name: "north" }).click();
    await expect.poll(() => times(stub, "north")).toBe(1);
    await expect(hint).toBeVisible();
    const input = page.locator("#connect-input");
    await input.fill("smile");
    await input.press("Enter");
    await expect.poll(() => times(stub, "smile")).toBe(1);
    await expectHidden(hint);
  });
});

test("forgets links that scroll away and keeps the newest working", async ({ page }) => {
  // More lines than MAX_SCROLLBACK_LINES (5000), each with a link, in six messages of a thousand.
  const chunk = (from: number) =>
    Array.from({ length: 1000 }, (_, i) => `Road ${from + i}: ` + osc8(`send:go%20${from + i}`, `path ${from + i}`) + "\r\n").join("");
  await play(page, [0, 1000, 2000, 3000, 4000, 5000].map((from) => ({ send: chunk(from) })), async (stub) => {
    const newest = page.getByRole("log").getByRole("link", { name: "path 5999", exact: true });
    await expect(newest).toBeVisible();
    await expect(page.locator("#connect-output").getByText("path 0", { exact: true })).toHaveCount(0);
    await newest.click();
    await expect.poll(() => times(stub, "go 5999")).toBe(1);
  });
});

/** The INFO subnegotiation that tells the stub each name it asked about has the value given, as latin1 text. */
const info = (values: Record<string, string>): string =>
  "\xff\xfa\x27\x02" + Object.entries(values).map(([name, value]) => `\x03${name}\x01${value}`).join("") + "\xff\xf0";
/** A stub step that waits for that INFO; a string step would be sent as UTF-8. */
const expectInfo = (values: Record<string, string>): StubStep => ({ expect: Buffer.from(info(values), "latin1") });
const ALL_OFF = Object.fromEntries(LINK_FEATURES.map((name) => [name, "0"] as const));

test("moves Tab and Shift+Tab between the output's links and summaries, wrapping, and leaves with Escape or a typed key", async ({ page }) => {
  const message =
    osc8("send:north", "north") + " " + osc8("send:south", "south") + " " + osc8("send:east", "east") + "\r\n" +
    MD_ON + "<details>\r\n<summary>Old news</summary>\r\nAsk about [the mill](<send:ask mill>).\r\n</details>\r\n" + MD_OFF;
  await play(page, [{ send: message }], async () => {
    const log = page.getByRole("log");
    const north = log.getByRole("link", { name: "north" });
    const south = log.getByRole("link", { name: "south" });
    const summary = log.locator("summary");
    const mill = log.getByRole("link", { name: "the mill" });
    const input = page.locator("#connect-input");
    const announce = page.locator("#connect-announce");
    await expect(summary).toHaveText("Old news");
    await expect(log.getByRole("link", { name: "east" })).toBeVisible();
    await expect(page.locator("#connect-help")).toContainText("Escape hides a link's tooltip, then returns to the input line");
    await expect(log).toHaveAccessibleDescription(/Tab moves between links and folding sections/);
    // The pointer, left on the output by the Connect click, would bring up another link's tooltip.
    await page.mouse.move(0, 0);
    await recordAnnouncements(page);

    await input.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(summary).toBeFocused();
    // The link in the folded section is skipped: the summary is the last stop.
    await page.keyboard.press("Tab");
    await expect(north).toBeFocused();
    await expect(announce).toHaveText("Wrapped to the start. Escape hides a link's tooltip, then returns to the input line.");
    await page.keyboard.press("Tab");
    await expect(south).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(north).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(summary).toBeFocused();
    await expect(announce).toHaveText("Wrapped to the end. Escape hides a link's tooltip, then returns to the input line.");
    expect(await announced(page)).toEqual([
      "Wrapped to the start. Escape hides a link's tooltip, then returns to the input line.",
      "Wrapped to the end. Escape hides a link's tooltip, then returns to the input line.",
    ]);

    await page.keyboard.press("Enter");
    await expect(mill).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(mill).toBeFocused();
    // The first Escape hides the link's tooltip and keeps focus; the next returns to the input line.
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("Send: ask mill");
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
    await expect(mill).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(input).toBeFocused();

    await page.keyboard.press("Shift+Tab");
    await expect(mill).toBeFocused();
    await page.keyboard.press("x");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("x");

    // From the buttons above, the output is one stop; Tab then stays inside it.
    await page.getByRole("button", { name: "Disconnect" }).focus();
    await page.keyboard.press("Tab");
    await expect(mill).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(north).toBeFocused();
    // With no tooltip showing, one Escape returns to the input line.
    await page.keyboard.press("Shift+Tab");
    await expect(mill).toBeFocused();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("Send: ask mill");
    await page.keyboard.press("Shift+Tab");
    await expect(summary).toBeFocused();
    await expect(tooltip).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(input).toBeFocused();
  });
});

test("turns links off and on with the Links switch, telling the game each time", async ({ page }) => {
  const message =
    "You see " + osc8("send:look", "a door", { style: { color: "#ff6600" } }) + " and " +
    osc8("send:pull%20lever", "the lever", { spoiler: true }) + ".\r\n";
  await play(page, [
    { send: message },
    expectInfo(ALL_OFF),
    { send: "The " + osc8("send:north", "north road") + " opens.\r\n" },
    expectInfo(EXPECTED),
  ], async (stub) => {
    const log = page.getByRole("log");
    const output = page.locator("#connect-output");
    const door = log.getByRole("link", { name: "a door" });
    const toggle = page.getByRole("button", { name: "Links", exact: true });
    await expect(door).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    // Beside Disconnect.
    expect(await toggle.evaluate((el) => el.parentElement?.contains(document.getElementById("connect-toggle")))).toBe(true);
    const colour = (await lookOf(door)).color;
    expect(colour).toBe("rgb(255, 102, 0)");
    await expect(door).toHaveAttribute("tabindex", "-1");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => received(stub).includes(info(ALL_OFF))).toBe(true);
    await expect(output).toContainText("The north road opens.");
    await expect(output.locator(".osc-link").filter({ hasText: "north road" })).toHaveCount(0);
    await expect(door).not.toHaveAttribute("tabindex");
    await expect(door).toHaveAttribute("aria-disabled", "true");
    expect((await lookOf(door)).color).toBe(colour);
    const before = received(stub).length;
    // A stopped link is marked disabled, so Playwright clicks it only when forced.
    await door.click({ force: true });
    await sendsNothingElse(page, stub, before);
    await expect(log.locator(".term-echo")).toHaveText(["marker"]);

    const cover = log.getByRole("button", { name: "Hidden text" });
    await expect(cover).toHaveAttribute("tabindex", "-1");
    // A covered spoiler can still be revealed, so it is not disabled; once revealed it is a stopped link.
    await expect(cover).not.toHaveAttribute("aria-disabled");
    await cover.click();
    await expect(output.locator(".osc-cover")).toHaveCount(0);
    const lever = log.getByRole("link", { name: "the lever" });
    await expect(lever).toHaveCount(1);
    await expect(lever).toHaveAttribute("aria-disabled", "true");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => received(stub).includes(info(EXPECTED))).toBe(true);
    await expect(door).toHaveAttribute("tabindex", "-1");
    await expect(door).not.toHaveAttribute("aria-disabled");
    await expect(lever).not.toHaveAttribute("aria-disabled");
    await door.click();
    await expect.poll(() => times(stub, "look")).toBe(1);
  });
});

test("starts with links on after a reload", async ({ page }) => {
  await play(page, [{ send: osc8("send:look", "a door") + "\r\n" }], async (stub) => {
    const toggle = page.getByRole("button", { name: "Links", exact: true });
    await expect(page.getByRole("log").getByRole("link", { name: "a door" })).toBeVisible();
    await toggle.click();
    await expect.poll(() => received(stub).includes(info(ALL_OFF))).toBe(true);
    await page.reload();
    await page.locator("#connect-address").fill(stub.url);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect.poll(() => stub.connections()).toBe(2);
    await expect(page.getByRole("log").getByRole("link", { name: "a door" })).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
  });
});

test("draws a Markdown link sent while links are off as plain text", async ({ page }) => {
  await play(page, [
    { send: "ready\r\n" },
    expectInfo(ALL_OFF),
    { send: MD_ON + "[look](<send:look>) around\r\n" + MD_OFF + "the end\r\n" },
  ], async () => {
    const output = page.locator("#connect-output");
    await expect(output).toContainText("ready");
    await page.getByRole("button", { name: "Links", exact: true }).click();
    await expect(output).toContainText("the end");
    await expect(output).toContainText("look around");
    await expect(output.locator(".osc-link")).toHaveCount(0);
    await expect(page.getByRole("log").getByRole("link")).toHaveCount(0);
  });
});

test("stops every link when the game disconnects, and shows a link still waiting", async ({ page }) => {
  const message =
    osc8("send:look", "a door") + " " + osc8("https://example.com/", "the website") + " " + osc8("prompt:cast", "a spell") + " " +
    osc8("send:up", "a ladder", { visibility: { action: "reveal", delay: 600000 } }) + "\r\n" +
    osc8Open("send:shout") + "still open\r\n";
  await play(page, [{ send: message }, { expect: "bye\r\n" }, { close: 1000 }], async () => {
    const output = page.locator("#connect-output");
    const log = page.getByRole("log");
    const input = page.locator("#connect-input");
    await expect(output).toContainText("still open");
    await expectHidden(linkNamed(page, "a ladder"));
    await page.evaluate(() => {
      const opened: string[] = [];
      Object.assign(window, { opened });
      window.open = (url) => {
        opened.push(String(url));
        return null;
      };
    });
    await recordAnnouncements(page);
    await input.fill("bye");
    await input.press("Enter");
    await expect(page.locator("#connect-status")).toContainText("Disconnected");

    await expect(linkNamed(page, "a ladder")).toBeVisible();
    await expect(log.getByRole("link", { name: "a ladder" })).toHaveCount(1);
    await expect.poll(() => announced(page)).toEqual(["a ladder"]);
    await expect(output.locator(".osc-link[tabindex]")).toHaveCount(0);
    await expect(output.locator(".osc-link")).toHaveCount(5);
    await expect(output.locator('.osc-link:not([aria-disabled="true"])')).toHaveCount(0);

    // Stopped links are marked disabled, so Playwright clicks them only when forced.
    await log.getByRole("link", { name: "a door" }).click({ force: true });
    await log.getByRole("link", { name: "the website" }).click({ force: true });
    await log.getByRole("link", { name: "a spell" }).click({ force: true });
    expect(await page.evaluate(() => Reflect.get(window, "opened"))).toEqual([]);
    await expect(input).toHaveValue("");
    await expect(log.locator(".term-echo")).toHaveText(["bye"]);

    // The link the game left open ends with the connection: the page's notice is not part of it.
    await expect(output.locator(".client-notice").last()).toContainText("Disconnected from");
    await expect(output.locator(".osc-link")).toHaveText(["a door", "the website", "a spell", "a ladder", "still open"]);
  });
});

test("gives a reconnected game working links, and leaves the old session's links stopped", async ({ page }) => {
  await play(page, [{ send: osc8("send:north", "north") + "\r\n" }, { expect: "bye\r\n" }, { close: 1000 }], async (stub) => {
    const output = page.locator("#connect-output");
    const input = page.locator("#connect-input");
    const links = output.locator(".osc-link").filter({ hasText: "north" });
    await expect(links).toHaveCount(1);
    await page.getByRole("button", { name: "Links", exact: true }).click();
    await input.fill("bye");
    await input.press("Enter");
    await expect(page.locator("#connect-status")).toContainText("Disconnected");

    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(links).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Links", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(links.first()).not.toHaveAttribute("tabindex");
    await expect(links.first()).toHaveAttribute("aria-disabled", "true");
    await expect(links.last()).toHaveAttribute("tabindex", "-1");
    await expect(links.last()).not.toHaveAttribute("aria-disabled");
    await links.last().click();
    await expect.poll(() => times(stub, "north")).toBe(1);
    const before = received(stub).length;
    await links.first().click({ force: true });
    await sendsNothingElse(page, stub, before);
  });
});
