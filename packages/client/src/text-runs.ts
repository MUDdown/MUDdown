import type { Color, LinkTable, TextRun, TextStyle } from "@muddown/shared";
import { escapeHtml } from "./renderer.js";

const CUBE = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];

const hex2 = (n: number): string => n.toString(16).padStart(2, "0");

const isByte = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 255;

/** Hex colour for a palette index; only defined for 16-255 (0-15 are theme colours rendered by class). */
export function paletteHex(index: number): string {
  if (index >= 232) {
    const g = 8 + 10 * (index - 232);
    return `#${hex2(g)}${hex2(g)}${hex2(g)}`;
  }
  if (index >= 16) {
    const n = index - 16;
    const r = CUBE[Math.floor(n / 36)];
    const g = CUBE[Math.floor(n / 6) % 6];
    const b = CUBE[n % 6];
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  }
  return "#000000";
}

function validColor(c: Color | undefined): Color | undefined {
  if (!c) return undefined;
  if (c.kind === "palette") return isByte(c.index) ? c : undefined;
  return isByte(c.r) && isByte(c.g) && isByte(c.b) ? c : undefined;
}

function colorHex(c: Color): string {
  return c.kind === "palette" ? paletteHex(c.index) : `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
}

/** The classes and inline styles that draw a style's colours and attributes. An OSC 8 address is not drawn. */
export function styleAttributes(s: TextStyle): { classes: string[]; styles: string[] } {
  let fg = validColor(s.fg);
  let bg = validColor(s.bg);
  if (s.inverse) [fg, bg] = [bg, fg];
  const classes: string[] = [];
  const styles: string[] = [];
  if (fg) {
    if (fg.kind === "palette" && fg.index < 16) classes.push(`fg-${fg.index}`);
    else styles.push(`color:${colorHex(fg)}`);
  }
  if (bg) {
    if (bg.kind === "palette" && bg.index < 16) classes.push(`bg-${bg.index}`);
    else styles.push(`background-color:${colorHex(bg)}`);
  }
  if (s.bold) classes.push("term-bold");
  if (s.faint) classes.push("term-faint");
  if (s.italic) classes.push("term-italic");
  if (s.underline) classes.push("term-underline");
  if (s.strike) classes.push("term-strike");
  if (s.overline) classes.push("term-overline");
  if (s.inverse) classes.push("term-inverse");
  return { classes, styles };
}

function renderRun(run: TextRun): string {
  const text = escapeHtml(run.text);
  if (!run.style) return text;
  const { classes, styles } = styleAttributes(run.style);
  if (!classes.length && !styles.length) return text;
  const cls = classes.length ? ` class="${classes.join(" ")}"` : "";
  const sty = styles.length ? ` style="${styles.join(";")}"` : "";
  return `<span${cls}${sty}>${text}</span>`;
}

/** The key of a run's link when the table holds a record for it. */
function linkKey(run: TextRun, links: LinkTable | undefined): string | undefined {
  const key = run.style?.link;
  return key !== undefined && links !== undefined && Object.hasOwn(links, key) ? key : undefined;
}

/** Linked text is a span that holds only its key; the page sets everything else from the engine. */
export function renderTextRuns(lines: TextRun[][], links?: LinkTable): string {
  return lines
    .map((runs) => {
      const drawn = runs.filter((r) => r.text !== "");
      let body = "";
      for (let i = 0; i < drawn.length; ) {
        const key = linkKey(drawn[i], links);
        if (key === undefined) {
          body += renderRun(drawn[i++]);
          continue;
        }
        let inner = "";
        while (i < drawn.length && linkKey(drawn[i], links) === key) inner += renderRun(drawn[i++]);
        body += `<span class="osc-link" data-link="${escapeHtml(key)}">${inner}</span>`;
      }
      return `<div class="term-line">${body || "<br>"}</div>`;
    })
    .join("");
}
