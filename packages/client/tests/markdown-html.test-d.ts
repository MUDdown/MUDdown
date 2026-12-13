import { describe, it } from "vitest";
import { MarkdownDrawer, renderMarkdownMessage } from "../src/markdown-html.js";

describe("DrawerOptions", () => {
  it("needs a TelnetLinks for the osc8 policy", () => {
    // @ts-expect-error: the osc8 policy needs telnetLinks
    renderMarkdownMessage("x", { links: "osc8" });
    // @ts-expect-error: the osc8 policy needs telnetLinks
    new MarkdownDrawer({ links: "osc8" });
  });
});
