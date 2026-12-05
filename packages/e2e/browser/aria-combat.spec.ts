import { FIXTURE_WORLD } from "../fixture-world.js";
import { expect, test, useBrowserServer } from "./fixtures.js";
import type { Page } from "@playwright/test";

// Its own server: attacking the training dummy changes its HP and nothing can restore it.
useBrowserServer({ worldDir: FIXTURE_WORLD });

async function playAsGuest(page: Page): Promise<void> {
  await page.goto(process.env.E2E_SITE_ORIGIN + "/play");
  await page.getByRole("button", { name: "Play as Guest" }).click();
  await expect(page.getByRole("log").getByRole("group", { name: "Room description" })).toBeVisible();
}

async function send(page: Page, command: string): Promise<void> {
  const input = page.getByLabel("Game command input");
  await input.fill(command);
  await input.press("Enter");
}

test("a combat block is a labelled group", async ({ page }) => {
  await playAsGuest(page);
  await send(page, "go east");
  await expect(page.locator("#game-output").getByRole("heading", { name: "Arena" })).toBeVisible();
  await send(page, "attack training-dummy");
  await expect(page.locator('#game-output [aria-label="Combat update"]').first()).toHaveAttribute("role", "group");
});
