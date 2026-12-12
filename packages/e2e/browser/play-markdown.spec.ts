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

test("a room's code block keeps its spacing, a nested list nests, and its exit links move the player", async ({ page }) => {
  await playAsGuest(page);
  const output = page.getByRole("log");
  await output.getByRole("group", { name: "Room description" }).getByRole("link", { name: "Up", exact: true }).click();
  const parlor = output.getByRole("group", { name: "Room description" }).nth(1);
  await expect(parlor.getByRole("heading", { name: "Parlor" })).toBeVisible();

  const code = parlor.locator("pre");
  await expect(code).toHaveCount(1);
  expect(await code.innerText()).toBe("   N\n W + E\n   S");
  await expect(parlor.locator("ul ul > li")).toHaveText("A red book lies open.");

  await parlor.getByRole("link", { name: "Down", exact: true }).click();
  await expect(output.getByRole("group", { name: "Room description" }).nth(2).getByRole("heading", { name: "Town Square" })).toBeVisible();
});

test("clicking a dialogue response sends its command", async ({ page }) => {
  await playAsGuest(page);
  const output = page.getByRole("log");
  const dialogue = output.getByRole("group", { name: "NPC dialogue" });
  await send(page, "go up");
  await expect(output.getByRole("heading", { name: "Parlor" })).toBeVisible();
  // Entering the parlor, the sage greets the player once.
  await expect(dialogue).toHaveCount(1);
  await send(page, "talk sage");
  await expect(dialogue).toHaveCount(2);
  await expect(dialogue.nth(1)).toContainText("Greetings, traveller. What would you know?");
  await dialogue.nth(1).getByRole("link", { name: '"Tell me the lore."', exact: true }).click();
  await expect(dialogue).toHaveCount(3);
  await expect(dialogue.nth(2)).toContainText("This land exists only to be tested.");
});

test("clicking Attack in a fight sends the attack", async ({ page }) => {
  await playAsGuest(page);
  const output = page.getByRole("log");
  await send(page, "go east");
  await expect(output.getByRole("heading", { name: "Arena" })).toBeVisible();
  await send(page, "attack training-dummy");
  const combat = output.getByRole("group", { name: "Combat update" });
  await expect(combat).toHaveCount(1);
  await combat.getByRole("link", { name: "Attack", exact: true }).click();
  await expect(combat).toHaveCount(2);
});
