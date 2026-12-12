/**
 * MUDdown-to-HTML renderer.
 *
 * Pure functions that convert MUDdown markup strings into HTML strings.
 * No DOM dependencies — safe to use in any JavaScript runtime.
 */

import { renderMarkdownMessage } from "./markdown-html.js";

/** Escape special HTML characters to prevent injection. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Convert a MUDdown markup string into an HTML string.
 *
 * Container-block fence lines (`:::room{…}`, `:::`, etc.) are removed outside code blocks;
 * the rest is read as Markdown Text and drawn with MUDdown's links live: the six game
 * schemes (as `a.game-link` with `data-scheme` / `data-target`), web addresses and site paths.
 */
export function renderMuddown(muddown: string): string {
  return renderMarkdownMessage(muddown, { links: "muddown" });
}
