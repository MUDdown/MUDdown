import { MARK_NAMES } from "@muddown/shared";
import type { ColumnAlign, MarkdownCell, MarkdownLine, MarkdownLink, MarkdownSpan, MessageMark, StyleRange, TableHints } from "@muddown/shared";
import { LineReader } from "@muddown/parser";
import type { ReadResult } from "@muddown/parser";
import { escapeHtml } from "./renderer.js";
import { styleAttributes } from "./text-runs.js";

// Draws the line records of the Markdown reader as HTML. Every piece of text and every attribute
// value a message supplies is escaped here, or checked against the values it may take.

export type DrawStep =
  | { op: "open"; tag: string; attrs?: Record<string, string> }   // open a container inside the current one
  | { op: "close" }                                               // close the innermost open container
  | { op: "leaf"; html: string }                                  // a complete element, added to the current container
  | { op: "drop" }                                                // remove the leaf added last, from the current container
  | { op: "dropPrevious" };                                       // remove the leaf added last to the message's previous block; comes before any leaf of this block

export type LinkPolicy = "muddown" | "none" | "osc8";
export interface TelnetLinks {
  /** The key for a Markdown link, or null when its destination gives no record. */
  fromMarkdown(link: MarkdownLink): string | null;
  /** Whether an OSC 8 key has a record. */
  has(key: string): boolean;
}
/** The `osc8` policy draws links only from `telnetLinks`, so it must have them. */
export type DrawerOptions =
  | { links: "muddown" | "none"; table?: TableHints }
  | { links: "osc8"; telnetLinks: TelnetLinks; table?: TableHints };

type OpenStep = Extract<DrawStep, { op: "open" }>;

/** A container lines are drawn into. Opened again once it has been drawn, it takes its continuing form. */
interface Frame { first: OpenStep; rest: OpenStep; drawn: boolean }

const frame = (first: OpenStep, rest: OpenStep = first): Frame => ({ first, rest, drawn: false });

/** An open list item and the list that holds it. */
interface OpenItem { list: Frame; ordered: boolean; item: Frame }

/** The open table: its frame, its body's frame, and the alignment its delimiter row set. */
interface OpenTable { table: Frame; body: Frame; align: ColumnAlign[] }

const GRIDS = ["none", "rows", "cols", "all"] as const;
const STRIPES = ["none", "rows"] as const;
const ALIGN_CLASS: Record<ColumnAlign, string> = { left: ' class="md-left"', center: ' class="md-center"', right: ' class="md-right"', none: "" };
const SECTION_REST: OpenStep = { op: "open", tag: "div", attrs: { class: "md-section-rest" } };
const ITEM_REST: OpenStep = { op: "open", tag: "li", attrs: { class: "md-continued" } };

const GAME_LINK = /^(cmd|go|item|npc|player|help):([^]+)$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The opening tag of a link under the `muddown` policy, or null if the destination may not be made live. */
function linkTag(link: MarkdownLink): string | null {
  const destination = link.destination;
  // A browser drops tabs and line ends from an address, which could make `/` and `//` one.
  if (CONTROL.test(destination)) return null;
  const title = link.title === undefined ? "" : ` title="${escapeHtml(link.title)}"`;
  const game = GAME_LINK.exec(destination);
  if (game) return `<a href="#" class="game-link" data-scheme="${game[1]}" data-target="${escapeHtml(game[2])}"${title}>`;
  if (/^https?:\/\//i.test(destination)) return `<a href="${escapeHtml(destination)}" rel="noopener noreferrer"${title}>`;
  // A browser reads `/\` as `//`, another site.
  if (destination[0] === "/" && destination[1] !== "/" && destination[1] !== "\\") return `<a href="${escapeHtml(destination)}"${title}>`;
  return null;
}

function spanHtml(text: string, span: MarkdownSpan): string {
  let out = escapeHtml(text);
  if (span.style) {
    const { classes, styles } = styleAttributes(span.style);
    if (classes.length > 0 || styles.length > 0) {
      const cls = classes.length > 0 ? ` class="${escapeHtml(classes.join(" "))}"` : "";
      const sty = styles.length > 0 ? ` style="${escapeHtml(styles.join(";"))}"` : "";
      out = `<span${cls}${sty}>${out}</span>`;
    }
  }
  if (span.code) out = `<code>${out}</code>`;
  if (span.strike) out = `<del>${out}</del>`;
  if (span.italic) out = `<em>${out}</em>`;
  if (span.bold) out = `<strong>${out}</strong>`;
  return out;
}

/** What groups consecutive spans into one link: a Markdown link, or under `osc8` an OSC 8 key. */
function linkOf(span: MarkdownSpan, links: LinkPolicy): MarkdownLink | string | undefined {
  return span.link ?? (links === "osc8" ? span.style?.link : undefined);
}

/** The key a link group is drawn with under the `osc8` policy, or null for none. A Markdown link takes the place of an OSC 8 key. */
function telnetKey(span: MarkdownSpan, telnet: TelnetLinks): { key: string; markdown: boolean } | null {
  if (span.link !== undefined) {
    const key = telnet.fromMarkdown(span.link);
    return key === null ? null : { key, markdown: true };
  }
  const key = span.style?.link;
  return key !== undefined && telnet.has(key) ? { key, markdown: false } : null;
}

/**
 * A line's text with its spans drawn. Spans of one link, which follow one another, are drawn inside one
 * `a` (policy `muddown`) or one keyed `span` (policy `osc8`). Keys drawn are added to `keys`.
 */
function inlineHtml(text: string, spans: readonly MarkdownSpan[] | undefined, links: LinkPolicy, telnet?: TelnetLinks, keys?: string[]): string {
  const list = spans ?? [];
  let out = "";
  let at = 0;
  for (let i = 0; i < list.length; ) {
    const first = list[i];
    const link = linkOf(first, links);
    const from = Math.max(at, first.start);
    out += escapeHtml(text.slice(at, from));
    at = from;
    let body = "";
    do {
      const span = list[i++];
      const start = Math.max(at, span.start);
      const end = Math.max(start, span.start + span.length);
      body += escapeHtml(text.slice(at, start)) + spanHtml(text.slice(start, end), span);
      at = end;
    } while (link !== undefined && i < list.length && linkOf(list[i], links) === link);
    if (links === "osc8") {
      const found = telnet === undefined ? null : telnetKey(first, telnet);
      if (found !== null) {
        keys?.push(found.key);
        out += `<span class="${found.markdown ? "osc-link md-link" : "osc-link"}" data-link="${escapeHtml(found.key)}">${body}</span>`;
        continue;
      }
    }
    const open = first.link !== undefined && links === "muddown" ? linkTag(first.link) : null;
    out += open === null ? body : `${open}${body}</a>`;
  }
  return out + escapeHtml(text.slice(at));
}

/** Draws line records as steps, each record after everything drawn so far. */
export class MarkdownDrawer {
  private readonly links: LinkPolicy;
  private readonly telnetLinks: TelnetLinks | undefined;
  private readonly tableAttrs: Record<string, string> = { class: "md-table" };
  private readonly rowHeaders: boolean;
  private taskCount = 0;
  /** The containers open in the current block, outermost first. */
  private open: Frame[] = [];
  /** Whether a leaf has been drawn in the current block. */
  private drewLeaf = false;
  /** Whether a leaf has been drawn in an earlier block. */
  private drewBefore = false;

  // What the records so far have left open, which the next record may carry on.
  private sections: Frame[] = [];
  private quotes: Frame[] = [];
  private items: OpenItem[] = [];
  /** Quote depth of the open items. */
  private itemQuote = 0;
  private table: OpenTable | null = null;
  private code: Frame | null = null;

  constructor(options: DrawerOptions) {
    this.links = options.links;
    this.telnetLinks = options.links === "osc8" ? options.telnetLinks : undefined;
    const { grid, stripes, rowHeaders } = options.table ?? {};
    if (GRIDS.some((value) => value === grid) && grid !== undefined) this.tableAttrs["data-grid"] = grid;
    if (STRIPES.some((value) => value === stripes) && stripes !== undefined) this.tableAttrs["data-stripes"] = stripes;
    this.rowHeaders = rowHeaders === true;
  }

  /** Tasks drawn so far. */
  get tasks(): number {
    return this.taskCount;
  }

  /** The next lines go into a new, empty block: nothing is open there. */
  newBlock(): void {
    this.drewBefore ||= this.drewLeaf;
    this.open = [];
    this.drewLeaf = false;
  }

  /** Steps that draw these lines after everything drawn so far. */
  add(result: ReadResult): DrawStep[] {
    const steps: DrawStep[] = [];
    result.lines.forEach((line, index) => {
      const replaces = index === 0 && result.replacesLast === true;
      // The drop comes before any container closes, while the leaf it removes is still the last one.
      // A replacement that arrives first in a new block removes the line it replaces from the block before.
      if (replaces && this.drewLeaf) steps.push({ op: "drop" });
      else if (replaces && this.drewBefore) steps.push({ op: "dropPrevious" });
      this.draw(line, replaces, replaces && !this.drewLeaf, steps);
    });
    return steps;
  }

  private draw(line: MarkdownLine, replaces: boolean, orphan: boolean, steps: DrawStep[]): void {
    const path = [...this.sectionPath(line, replaces), ...this.quotePath(line), ...this.itemPath(line)];
    if (line.kind === "code") {
      if (line.first || this.code === null) {
        const attrs: Record<string, string> = { class: "md-code" };
        if (line.language !== undefined) attrs["data-language"] = line.language;
        this.code = frame({ op: "open", tag: "pre", attrs }, { op: "open", tag: "pre", attrs: { class: "md-code" } });
      }
      path.push(this.code);
    } else this.code = null;
    if (line.kind === "tableHeader" || line.kind === "tableRow") return this.drawTable(line, path, steps);
    this.table = null;

    switch (line.kind) {
      case "blank":
        return this.leaf(path, '<div class="md-line md-blank"></div>', steps);
      case "rule":
        return this.leaf(path, '<hr class="md-line">', steps);
      case "paragraph":
        return this.leaf(path, `<p class="md-line">${this.inline(line)}</p>`, steps);
      case "heading":
        return this.leaf(path, `<h${line.level} class="md-line">${this.inline(line)}</h${line.level}>`, steps);
      case "item": {
        const keys: string[] = [];
        const text = this.inline(line, keys);
        const link = keys.length > 0 ? ` data-link="${escapeHtml(keys[0])}"` : "";
        const box = line.task === undefined ? "" : `<span class="md-box" role="img" data-state="${line.task}" aria-label="${line.task === "open" ? "not done" : "done"}"${link}></span>`;
        return this.leaf(path, `<span class="md-line md-item-text">${box}${text}</span>`, steps);
      }
      case "continuation":
        return this.leaf(path, `<p class="md-line md-continuation">${this.inline(line)}</p>`, steps);
      case "code":
        return this.leaf(path, `<div class="md-line md-code-line">${line.text === "" ? "<br>" : inlineHtml(line.text, line.spans, this.links === "osc8" ? "osc8" : "none", this.telnetLinks)}</div>`, steps);
      case "summary": {
        const text = this.inline(line);
        if (orphan) return this.leaf(path, `<p class="md-line">${text}</p>`, steps);
        return this.leaf(path, `<summary class="md-line">${line.text === "" ? "Details" : text}</summary>`, steps);
      }
    }
  }

  private inline(line: { text: string; spans?: readonly MarkdownSpan[] }, keys?: string[]): string {
    return inlineHtml(line.text, line.spans, this.links, this.telnetLinks, keys);
  }

  /** A header starts a table; a row carries on the open one. */
  private drawTable(line: Extract<MarkdownLine, { kind: "tableHeader" | "tableRow" }>, path: Frame[], steps: DrawStep[]): void {
    if (line.kind === "tableHeader" || this.table === null) {
      const open: OpenStep = { op: "open", tag: "table", attrs: this.tableAttrs };
      this.table = { table: frame(open), body: frame({ op: "open", tag: "tbody" }), align: line.kind === "tableHeader" ? line.align : [] };
    }
    const table = this.table;
    if (line.kind === "tableRow") {
      const cells = line.cells.map((cell, i) =>
        i === 0 && this.rowHeaders ? this.cellHtml('th scope="row"', "th", cell, table.align[i]) : this.cellHtml("td", "td", cell, table.align[i]));
      return this.leaf([...path, table.table, table.body], `<tr class="md-line">${cells.join("")}</tr>`, steps);
    }
    this.moveTo([...path, table.table], steps);
    // A header row with no text in any cell is not drawn.
    if (line.cells.some((cell) => cell.text !== "")) {
      const cells = line.cells.map((cell, i) => this.cellHtml('th scope="col"', "th", cell, table.align[i]));
      steps.push({ op: "open", tag: "thead" }, { op: "leaf", html: `<tr class="md-line">${cells.join("")}</tr>` }, { op: "close" });
      this.drewLeaf = true;
    }
    this.moveTo([...path, table.table, table.body], steps);
  }

  private cellHtml(open: string, tag: string, cell: MarkdownCell, align: ColumnAlign | undefined): string {
    return `<${open}${ALIGN_CLASS[align ?? "none"]}>${this.inline(cell)}</${tag}>`;
  }

  /** The sections around a record. A summary opens a section unless it fills in the one opened last. */
  private sectionPath(line: MarkdownLine, replaces: boolean): Frame[] {
    const depth = line.section ?? 0;
    const path = this.sections.slice(0, depth);
    if (line.kind === "summary" && !replaces) {
      path.length = depth - 1;
      path.push(frame({ op: "open", tag: "details", attrs: line.open ? { class: "md-section", open: "" } : { class: "md-section" } }, SECTION_REST));
    }
    // Quotes and lists do not carry on into another section.
    if (path.length !== this.sections.length || path.some((section, i) => section !== this.sections[i])) {
      this.quotes = [];
      this.items = [];
    }
    this.sections = path;
    return path;
  }

  /** The quotes around a record. A quote carries on while the records that follow are at least as deep. */
  private quotePath(line: MarkdownLine): Frame[] {
    const depth = line.quote ?? 0;
    this.quotes = this.quotes.slice(0, depth);
    while (this.quotes.length < depth) this.quotes.push(frame({ op: "open", tag: "blockquote" }));
    return this.quotes;
  }

  /** The lists and open items around a record. A blank line and a paragraph leave the items open, as the reader does. */
  private itemPath(line: MarkdownLine): Frame[] {
    if (line.kind === "blank" || line.kind === "paragraph") return [];
    if (line.kind !== "item" && line.kind !== "continuation") {
      this.items = [];
      return [];
    }
    const quote = line.quote ?? 0;
    if (quote !== this.itemQuote) this.items = [];
    this.itemQuote = quote;
    if (line.kind === "item") {
      const ordered = line.marker === "ordered";
      const previous = this.items[line.list - 1];
      this.items = this.items.slice(0, line.list - 1);
      const list = previous !== undefined && previous.ordered === ordered ? previous.list : frame({ op: "open", tag: ordered ? "ol" : "ul" });
      const attrs: Record<string, string> = {};
      if (line.marker === "ordered") attrs.value = String(line.number);
      if (line.task !== undefined) {
        attrs.class = "md-task";
        attrs["data-task"] = String(++this.taskCount);
      }
      this.items.push({ list, ordered, item: frame(Object.keys(attrs).length > 0 ? { op: "open", tag: "li", attrs } : { op: "open", tag: "li" }, ITEM_REST) });
    } else this.items = this.items.slice(0, line.list);
    return this.items.flatMap(({ list, item }) => [list, item]);
  }

  private leaf(path: Frame[], html: string, steps: DrawStep[]): void {
    this.moveTo(path, steps);
    steps.push({ op: "leaf", html });
    this.drewLeaf = true;
  }

  /** Close what differs from `path`, innermost first, then open what is missing. */
  private moveTo(path: Frame[], steps: DrawStep[]): void {
    let keep = 0;
    while (keep < this.open.length && keep < path.length && this.open[keep] === path[keep]) keep++;
    for (let i = this.open.length; i > keep; i--) steps.push({ op: "close" });
    this.open.length = keep;
    for (const container of path.slice(keep)) {
      steps.push(container.drawn ? container.rest : container.first);
      container.drawn = true;
      this.open.push(container);
    }
  }
}

/** The HTML the steps build; containers still open are closed. */
export function stepsToHtml(steps: DrawStep[]): string {
  const out: string[] = [];
  const tags: string[] = [];
  let last = -1;
  for (const step of steps) {
    switch (step.op) {
      case "open": {
        const attrs = Object.entries(step.attrs ?? {}).map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join("");
        out.push(`<${step.tag}${attrs}>`);
        tags.push(step.tag);
        break;
      }
      case "close": {
        const tag = tags.pop();
        if (tag !== undefined) out.push(`</${tag}>`);
        break;
      }
      case "leaf":
        last = out.push(step.html) - 1;
        break;
      case "drop":
        if (last >= 0) out[last] = "";
        last = -1;
        break;
      case "dropPrevious":
        // The previous block is not in these steps.
        break;
    }
  }
  while (tags.length > 0) out.push(`</${tags.pop()}>`);
  return out.join("");
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

function validRange(value: unknown): value is StyleRange {
  return isObject(value) && isCount(value.start) && isCount(value.length) && isObject(value.style);
}

/** An envelope's styles when they have one valid array of ranges for each of its lines; otherwise none (spec §6.2.1). */
export function validStyles(value: unknown, lines: number): StyleRange[][] | undefined {
  if (!Array.isArray(value) || value.length !== lines) return undefined;
  const styles: StyleRange[][] = [];
  for (const ranges of value) {
    if (!Array.isArray(ranges) || !ranges.every(validRange)) return undefined;
    styles.push(ranges);
  }
  return styles;
}

const CONTAINER_FENCES = [/^:::[\w-]+\{[^}]*\}\s*$/, /^:::[\w-]+\s*$/, /^:::\s*$/];

/** Draw one whole message: remove container fence lines outside code blocks, read every line, end, draw. */
export function renderMarkdownMessage(
  muddown: string,
  options: ({ links?: "muddown" | "none" } | { links: "osc8"; telnetLinks: TelnetLinks }) & { styles?: StyleRange[][]; table?: TableHints } = {},
): string {
  const drawer = new MarkdownDrawer(options.links === "osc8"
    ? { links: "osc8", telnetLinks: options.telnetLinks, table: options.table }
    : { links: options.links ?? "none", table: options.table });
  const reader = new LineReader();
  const steps: DrawStep[] = [];
  const styles = validStyles(options.styles, muddown.split(/\r?\n/).length);
  const lines = muddown === "" ? [] : muddown.split(/\r?\n/);
  lines.forEach((text, i) => {
    if (!reader.inCode && CONTAINER_FENCES.some((fence) => fence.test(text))) return;
    steps.push(...drawer.add(reader.line(text, styles?.[i])));
  });
  reader.end();
  return stepsToHtml(steps);
}

/** A mark the page may draw: one of MARK_NAMES or six hexadecimal digits. */
export function validMark(value: unknown): MessageMark | undefined {
  if (typeof value !== "string") return undefined;
  return MARK_NAMES.some((name) => name === value) || /^[0-9a-fA-F]{6}$/.test(value) ? value : undefined;
}
