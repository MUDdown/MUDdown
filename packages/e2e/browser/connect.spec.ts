import { loginScript, startTelnetStub } from "@muddown/harness";
import type { Page } from "@playwright/test";
import { FIXTURE_WORLD } from "../fixture-world.js";
import { expect, test, useBrowserServer } from "./fixtures.js";

// The site layout calls /auth/me on every page.
useBrowserServer({ worldDir: FIXTURE_WORLD });

/** Waits for the layout's sign-in check too, so a later navigation does not abort it. */
async function open(page: Page, path = "/connect/"): Promise<void> {
  const [authMe] = await Promise.all([
    page.waitForResponse((res) => new URL(res.url()).pathname === "/auth/me"),
    page.goto(process.env.E2E_SITE_ORIGIN + path),
  ]);
  await authMe.finished();
}

async function connectTo(page: Page, url: string): Promise<void> {
  await page.locator("#connect-address").fill(url);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
}

test("shows the address box and no game list while the list is empty", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("heading", { name: "Connect to a game" })).toBeVisible();
  await expect(page.getByLabel("Game address")).toBeVisible();
  await expect(page.locator("#connect-games")).toBeHidden();
  await expect(page.locator("#connect-session")).toBeHidden();
});

test("rejects a bad address without connecting", async ({ page }) => {
  await open(page);
  await connectTo(page, "https://example.com");
  await expect(page.getByRole("alert")).toHaveText("The address must start with wss://.");
  await expect(page.locator("#connect-session")).toBeHidden();
});

test("plays through a login", async ({ page }) => {
  const stub = await startTelnetStub({ script: loginScript({ name: "hero", password: "s3cret" }) });
  try {
    const host = new URL(stub.url).host;
    await open(page);
    await connectTo(page, stub.url);
    const status = page.locator("#connect-status");
    const log = page.getByRole("log");
    const output = page.locator("#connect-output");
    const input = page.locator("#connect-input");

    await expect(status).toContainText("Connected");
    await expect(status).toContainText(host);

    await expect(log).toContainText("Welcome to the Stub MUD");
    await expect(page.locator("#connect-output .fg-2")).toHaveText("Welcome");

    await expect(log).toContainText("Choice [1]:");
    await input.fill("1");
    await input.press("Enter");
    await expect(log).toContainText("Character name:");
    await input.fill("hero");
    await input.press("Enter");

    await expect(log).toContainText("Password:");
    await expect(input).toHaveAttribute("type", "password");
    await input.fill("s3cret");
    await input.press("Enter");

    await expect(log).toContainText("The Stub Room");
    await expect(input).toHaveAttribute("type", "text");

    await expect(output).not.toContainText("s3cret");
    await input.press("ArrowUp");
    await expect(input).toHaveValue("hero");

    await expect(log).toContainText("<script>alert(1)</script> <img src=x onerror=alert(1)> [x](cmd:drop all) :::room");
    await expect(page.locator("#connect-output a")).toHaveCount(0);
    await expect(page.locator("#connect-output script")).toHaveCount(0);
    await expect(page.locator("#connect-output img")).toHaveCount(0);

    expect(stub.problems()).toEqual([]);
  } finally {
    await stub.stop();
  }
});

test("stores nothing", async ({ page }) => {
  const stub = await startTelnetStub({ script: [{ send: "hi\r\n" }, { expect: "x\r\n" }, { send: "ok\r\n" }] });
  try {
    await open(page);
    await connectTo(page, stub.url);
    const log = page.getByRole("log");
    const input = page.locator("#connect-input");
    await expect(log).toContainText("hi");
    await input.fill("x");
    await input.press("Enter");
    await expect(log).toContainText("ok");

    expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
    expect(await page.context().cookies(process.env.E2E_SITE_ORIGIN)).toEqual([]);
  } finally {
    await stub.stop();
  }
});

test("shows a disconnect and offers to reconnect", async ({ page }) => {
  const stub = await startTelnetStub({ script: [{ send: "bye\r\n" }, { close: 4000 }] });
  try {
    await open(page);
    await connectTo(page, stub.url);
    await expect(page.locator("#connect-output .client-notice").last()).toContainText("Disconnected from");
    await expect(page.locator("#connect-status")).toContainText("Disconnected");
    const reconnect = page.getByRole("button", { name: "Reconnect" });
    await expect(reconnect).toBeVisible();
    await reconnect.click();
    await expect.poll(() => stub.connections()).toBe(2);
  } finally {
    await stub.stop();
  }
});

test("returns hidden input to visible and empties it when the connection drops", async ({ page }) => {
  const stub = await startTelnetStub({
    script: [
      { send: "Password: " },
      { send: Uint8Array.from([255, 251, 1]) },
      { expect: Uint8Array.from([255, 253, 1]) },
      { wait: 1500 },
      { close: 1000 },
    ],
  });
  try {
    await open(page);
    await connectTo(page, stub.url);
    const input = page.locator("#connect-input");
    await expect(input).toHaveAttribute("type", "password");
    await input.fill("secret");
    await expect(page.locator("#connect-status")).toContainText("Disconnected");
    await expect(input).toHaveAttribute("type", "text");
    await expect(input).toHaveValue("");
    await expect(page.getByRole("log")).not.toContainText("secret");
  } finally {
    await stub.stop();
  }
});

test("empties a partly typed password when the game turns echo back on", async ({ page }) => {
  const stub = await startTelnetStub({
    script: [
      { send: "Password: " },
      { send: Uint8Array.from([255, 251, 1]) },
      { expect: Uint8Array.from([255, 253, 1]) },
      { wait: 1500 },
      { send: Uint8Array.from([255, 252, 1]) },
      { wait: 60_000 },
    ],
  });
  try {
    await open(page);
    await connectTo(page, stub.url);
    const input = page.locator("#connect-input");
    await expect(input).toHaveAttribute("type", "password");
    await input.fill("hunter2");
    // The box must still be masked and holding the text, or the stub's wait ran out first.
    await expect(input).toHaveAttribute("type", "password");
    await expect(input).toHaveValue("hunter2");
    await expect.poll(() => input.getAttribute("type")).toBe("text");
    await expect(page.locator("#connect-status")).toContainText("Connected");
    await expect(input).toHaveValue("");
    await input.press("Enter");
    await expect(page.locator("#connect-output")).not.toContainText("hunter2");
    await input.press("ArrowUp");
    await expect(input).not.toHaveValue("hunter2");
  } finally {
    await stub.stop();
  }
});

test("keeps at most 5,000 lines", async ({ page }) => {
  const numbered = Array.from({ length: 5200 }, (_, i) => `line ${String(i + 1).padStart(4, "0")}\r\n`);
  const frames = [];
  for (let i = 0; i < numbered.length; i += 400) frames.push({ send: numbered.slice(i, i + 400).join("") });
  const stub = await startTelnetStub({ script: frames });
  try {
    await open(page);
    await connectTo(page, stub.url);
    const log = page.getByRole("log");
    await expect(log).toContainText("line 5200");
    expect(await page.locator("#connect-output .term-line").count()).toBeLessThanOrEqual(5000);
    await expect(log).not.toContainText("line 0001");
  } finally {
    await stub.stop();
  }
});

test("does not connect from a link", async ({ page }) => {
  for (const path of ["/connect/#game=nope", "/connect/?url=wss://example.com"]) {
    await open(page, path);
    await expect(page.getByRole("heading", { name: "Connect to a game" })).toBeVisible();
    await expect(page.locator("#connect-session")).toBeHidden();
    await expect(page.locator("#connect-address")).toHaveValue("");
  }
});

test("keeps the palette colour in inverse video", async ({ page }) => {
  const stub = await startTelnetStub({ script: [{ send: "\x1b[7;31mR\x1b[0m \x1b[7mP\x1b[0m\r\n" }] });
  try {
    await open(page);
    await connectTo(page, stub.url);
    const output = page.locator("#connect-output");
    await expect(output).toContainText("R P");
    const styles = await output.evaluate((el) => {
      const find = (text: string) => [...el.querySelectorAll("span")].find((s) => s.textContent === text);
      const probe = document.createElement("span");
      probe.className = "bg-1";
      el.appendChild(probe);
      const red = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const r = find("R");
      const p = find("P");
      const session = document.querySelector("#connect-session");
      if (!r || !p || !session) throw new Error("inverse spans not found");
      return {
        red,
        r: getComputedStyle(r).backgroundColor,
        pColor: getComputedStyle(p).color,
        pBackground: getComputedStyle(p).backgroundColor,
        surface: getComputedStyle(session).backgroundColor,
        text: getComputedStyle(el).color,
      };
    });
    expect(styles.r).toBe(styles.red);
    expect(styles.pColor).toBe(styles.surface);
    expect(styles.pBackground).toBe(styles.text);
  } finally {
    await stub.stop();
  }
});
