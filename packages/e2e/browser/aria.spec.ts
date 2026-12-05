import { FIXTURE_WORLD } from "../protocol/helpers.js";
import { expect, test, useBrowserServer } from "./fixtures.js";
import type { Page } from "@playwright/test";

useBrowserServer({ worldDir: FIXTURE_WORLD });

async function playAsGuest(page: Page): Promise<void> {
  await page.goto(process.env.E2E_SITE_ORIGIN + "/play");
  await page.getByRole("button", { name: "Play as Guest" }).click();
  await expect(page.getByRole("log").getByRole("group", { name: "Room description" })).toBeVisible();
}

// Only help's output contains this text; the welcome system block does not.
const HELP_TEXT = "for detailed usage and examples";

async function send(page: Page, command: string): Promise<void> {
  const input = page.getByLabel("Game command input");
  await input.fill(command);
  await input.press("Enter");
}

// Spec §8 and AGENTS.md list different roles; see #151.
test.describe("ARIA roles on /play (pins current behaviour)", () => {
  test("the output pane is a polite log", async ({ page }) => {
    await playAsGuest(page);
    const output = page.locator("#game-output");
    await expect(output).toHaveAttribute("role", "log");
    await expect(output).toHaveAttribute("aria-live", "polite");
  });

  test("a room block is a labelled group", async ({ page }) => {
    await playAsGuest(page);
    const room = page.locator('#game-output [aria-label="Room description"]').first();
    await expect(room).toHaveAttribute("role", "group");
  });

  test("a system block is a labelled group", async ({ page }) => {
    await playAsGuest(page);
    await send(page, "help");
    await expect(page.locator("#game-output")).toContainText(HELP_TEXT);
    const help = page.locator('#game-output [aria-label="System message"]').filter({ hasText: HELP_TEXT });
    await expect(help).toHaveAttribute("role", "group");
  });

  test("a dialogue block is a labelled group", async ({ page }) => {
    await playAsGuest(page);
    await send(page, "go up");
    await expect(page.locator("#game-output").getByRole("heading", { name: "Parlor" })).toBeVisible();
    await send(page, "talk sage");
    await expect(page.locator('#game-output [aria-label="NPC dialogue"]').first()).toHaveAttribute("role", "group");
  });

  test("a combat block is a labelled group", async ({ page }) => {
    await playAsGuest(page);
    await send(page, "go east");
    await expect(page.locator("#game-output").getByRole("heading", { name: "Arena" })).toBeVisible();
    await send(page, "attack training-dummy");
    await expect(page.locator('#game-output [aria-label="Combat update"]').first()).toHaveAttribute("role", "group");
  });

  test("no block inside the log carries a landmark or live-region role", async ({ page }) => {
    await playAsGuest(page);
    await send(page, "help");
    await expect(page.locator("#game-output")).toContainText(HELP_TEXT);
    await expect(page.locator("#game-output").locator('[role="main"], [role="alert"], [role="log"]')).toHaveCount(0);
  });
});
