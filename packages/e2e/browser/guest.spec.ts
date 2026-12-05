import { FIXTURE_WORLD } from "../fixture-world.js";
import { expect, test, useBrowserServer } from "./fixtures.js";
import type { Page } from "@playwright/test";

useBrowserServer({ worldDir: FIXTURE_WORLD });

async function playAsGuest(page: Page): Promise<void> {
  await page.goto(process.env.E2E_SITE_ORIGIN + "/play");
  await page.getByRole("button", { name: "Play as Guest" }).click();
  await expect(page.getByRole("log").getByRole("group", { name: "Room description" })).toBeVisible();
}

test("a guest reaches the starting room", async ({ page }) => {
  await playAsGuest(page);
  await expect(page.locator("#game-output")).toContainText("Welcome to Northkeep");
  await expect(page.locator('#game-output [aria-label="Room description"]').last()).toBeVisible();
});

test("clicking an exit link moves the player", async ({ page }) => {
  await playAsGuest(page);
  const output = page.getByRole("log");
  const north = output.getByRole("link", { name: "North", exact: true });
  await expect(north).toBeVisible();
  await north.click();
  await expect(output.getByRole("heading", { name: "Armory" })).toBeVisible();
});

test("typing a command and pressing Enter sends it", async ({ page }) => {
  await playAsGuest(page);
  const input = page.getByLabel("Game command input");
  await input.fill("inventory");
  await input.press("Enter");
  await expect(page.getByRole("log")).toContainText("Your inventory is empty");
});

test("the up arrow recalls the previous command", async ({ page }) => {
  await playAsGuest(page);
  const input = page.getByLabel("Game command input");
  await input.fill("inventory");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await input.press("ArrowUp");
  await expect(input).toHaveValue("inventory");
});

test("the inventory panel updates after taking an item", async ({ page }) => {
  // The panel is off by default; the mode is a stored preference.
  await page.addInitScript(() => localStorage.setItem("muddown_inv_mode", "persistent"));
  await playAsGuest(page);
  const panel = page.getByRole("complementary", { name: "Inventory and equipment" });
  await expect(panel).toContainText("Your inventory is empty.");
  const input = page.getByLabel("Game command input");
  await input.fill("go north");
  await input.press("Enter");
  await expect(page.getByRole("log").getByRole("heading", { name: "Armory" })).toBeVisible();
  await input.fill("take brass-key");
  await input.press("Enter");
  await expect(panel.getByRole("list", { name: "Inventory items" })).toContainText("Brass Key");
  // The armory is shared by the file's server; put the key back.
  await input.fill("drop brass-key");
  await input.press("Enter");
  await expect(panel).toContainText("Your inventory is empty.");
});

test("the page never contacts port 3300", async ({ page }) => {
  const urls: string[] = [];
  page.on("request", (req) => urls.push(req.url()));
  page.on("websocket", (ws) => urls.push(ws.url()));
  await playAsGuest(page);
  await expect(page.locator("#game-output")).toContainText("Welcome to Northkeep");
  expect(urls.length).toBeGreaterThan(0);
  expect(urls.filter((u) => new URL(u).port === "3300")).toEqual([]);
});
