import { FIXTURE_WORLD } from "../protocol/helpers.js";
import { expect, test, useBrowserServer } from "./fixtures.js";

const ctx = useBrowserServer({ worldDir: FIXTURE_WORLD, auth: true });

test("a logged-in player with an active character skips the picker and is greeted by name", async ({ page, context }) => {
  const hero = ctx.server.seedCharacter({ name: "Aldric" });
  await context.addCookies([{ name: "muddown_session", value: hero.sessionToken, url: ctx.server.httpUrl }]);
  await page.goto(process.env.E2E_SITE_ORIGIN + "/play");
  const output = page.getByRole("log");
  await expect(output.getByRole("group", { name: "Room description" })).toBeVisible();
  await expect(page.locator("#auth-display-name")).toHaveText("Aldric");
  await expect(output).toContainText("Aldric");
});
