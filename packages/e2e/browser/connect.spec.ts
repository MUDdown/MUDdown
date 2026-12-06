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
  await expect(page.getByRole("alert")).toHaveText("Use a wss:// address.");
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
    await expect(page.locator("#connect-output .term-echo")).toHaveText(["1", "hero"]);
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
    const requests: string[] = [];
    page.on("request", (req) => requests.push(req.url()));
    await connectTo(page, stub.url);
    const log = page.getByRole("log");
    const input = page.locator("#connect-input");
    await expect(log).toContainText("hi");
    await input.fill("x");
    await input.press("Enter");
    await expect(log).toContainText("ok");
    expect(requests).toEqual([]);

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
    const kept = await page.locator("#connect-output .term-line").count();
    expect(kept).toBeLessThanOrEqual(5000);
    expect(kept).toBeGreaterThan(4000);
    await expect(log).not.toContainText("line 0001");
    await expect(log).toContainText("line 1201");
  } finally {
    await stub.stop();
  }
});

test("does not connect from a link", async ({ page }) => {
  const stub = await startTelnetStub({ script: [{ send: "should never be seen\r\n" }] });
  try {
    for (const path of ["/connect/#game=nope", `/connect/?url=${encodeURIComponent(stub.url)}`]) {
      await open(page, path);
      await expect(page.getByRole("heading", { name: "Connect to a game" })).toBeVisible();
      await expect(page.locator("#connect-session")).toBeHidden();
      await expect(page.locator("#connect-address")).toHaveValue("");
      // Prove the page script has run, so "nothing happened" is not just "nothing loaded yet".
      await connectTo(page, "https://x");
      await expect(page.getByRole("alert")).toHaveText("Use a wss:// address.");
      await expect(page.locator("#connect-session")).toBeHidden();
    }
    expect(stub.connections()).toBe(0);
  } finally {
    await stub.stop();
  }
});

test("sends an empty line when Enter is pressed on an empty box", async ({ page }) => {
  const stub = await startTelnetStub({ script: [{ send: "--More--" }, { expect: "\r\n" }, { send: "page two\r\n" }] });
  try {
    await open(page);
    await connectTo(page, stub.url);
    await expect(page.getByRole("log")).toContainText("--More--");
    await page.locator("#connect-input").press("Enter");
    await expect(page.getByRole("log")).toContainText("page two");
    expect(stub.problems()).toEqual([]);
  } finally {
    await stub.stop();
  }
});

test("gives each command sent before a reply its own line", async ({ page }) => {
  const stub = await startTelnetStub({ script: [{ send: "> " }, { wait: 5000 }] });
  try {
    await open(page);
    await connectTo(page, stub.url);
    const output = page.locator("#connect-output");
    await expect(output.locator(".term-prompt")).toHaveText(">");
    const input = page.locator("#connect-input");
    await input.fill("look");
    await input.press("Enter");
    await input.fill("north");
    await input.press("Enter");
    await expect(output.locator(".term-line:has(.term-echo)")).toHaveText([/^>\s*look$/, "north"]);
    await expect(output).not.toContainText("looknorth", { useInnerText: true });
  } finally {
    await stub.stop();
  }
});

test("ignores Enter while an input method is composing", async ({ page }) => {
  const stub = await startTelnetStub({ script: [{ send: "hello\r\n" }, { wait: 5000 }] });
  try {
    await open(page);
    await connectTo(page, stub.url);
    await expect(page.getByRole("log")).toContainText("hello");
    const input = page.locator("#connect-input");
    await input.fill("kon");
    const before = stub.received().length;
    await input.evaluate((el) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(300);
    await expect(input).toHaveValue("kon");
    expect(stub.received().length).toBe(before);
  } finally {
    await stub.stop();
  }
});

test("says it could not connect when nothing is listening", async ({ page }) => {
  const stub = await startTelnetStub({ script: [] });
  const url = stub.url;
  await stub.stop();
  await open(page);
  await connectTo(page, url);
  const failure = `Could not connect to ${new URL(url).host}.`;
  const notices = page.locator("#connect-output .client-notice");
  await expect(notices.last()).toHaveText(failure);
  await expect(notices.filter({ hasText: "Could not connect" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Reconnect" })).toBeVisible();
});

test("tells the game the terminal size", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  const stub = await startTelnetStub({
    script: [
      { send: Uint8Array.from([255, 253, 31]) },
      { expect: Uint8Array.from([255, 251, 31]) },
      { send: "hi\r\n" },
      { wait: 5000 },
    ],
  });
  try {
    await open(page);
    await connectTo(page, stub.url);
    await expect(page.getByRole("log")).toContainText("hi");
    const findNaws = () => {
      const b = stub.received();
      for (let i = 0; i + 8 < b.length; i++) {
        if (b[i] === 255 && b[i + 1] === 250 && b[i + 2] === 31 && b[i + 7] === 255 && b[i + 8] === 240) {
          return { cols: b[i + 3] * 256 + b[i + 4], rows: b[i + 5] * 256 + b[i + 6] };
        }
      }
      return undefined;
    };
    await expect.poll(findNaws).toBeDefined();
    const size = findNaws();
    expect(size?.cols).toBeGreaterThanOrEqual(21);
    expect(size?.cols).toBeLessThanOrEqual(200);
    expect(size?.rows).toBeGreaterThanOrEqual(10);
    expect(size).not.toEqual({ cols: 80, rows: 24 });
  } finally {
    await stub.stop();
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
