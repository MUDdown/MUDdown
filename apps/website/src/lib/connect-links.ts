import { LinkEngine } from "@muddown/client";
import type { LinkEffect, LinkView, MarkdownPart } from "@muddown/client";
import { SCROLLBACK_LINE } from "./connect.js";

type LinkTable = MarkdownPart["links"];
type LinkLook = LinkView["look"];
type LinkColor = NonNullable<LinkLook["color"]>;

/** What the page does for a link: send a line the way a typed one is sent, and fill the input line. */
export interface LinkPage {
  send(line: string): void;
  fill(text: string): void;
}

/** The elements a click or a key activates: a link, and a task's box, which carries its text's first link. */
const ACTIVATES = ".osc-link[data-link], .md-box[data-link]";
/** How long the pointer rests on a link before its tooltip shows. */
const REST_MS = 400;
/** How long the tooltip waits before hiding, so the pointer can move onto it. */
const LEAVE_MS = 150;
const LINE_STYLES = new Set(["solid", "wavy", "dotted", "dashed"]);
/** The inline properties a link's look sets; each redraw clears them first. */
const LOOK_PROPERTIES = [
  "color", "background-color", "font-weight", "font-style",
  "text-decoration-line", "text-decoration-style", "text-decoration-color",
];

const isByte = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 255;
const rgb = (c: LinkColor | undefined): string | undefined =>
  c !== undefined && isByte(c.r) && isByte(c.g) && isByte(c.b) ? `rgb(${c.r}, ${c.g}, ${c.b})` : undefined;

/** Sets a link's look as checked inline styles. A property the look leaves out keeps the text's own formatting. */
function paint(element: HTMLElement, look: LinkLook): void {
  const style = element.style;
  for (const name of LOOK_PROPERTIES) style.removeProperty(name);
  const color = rgb(look.color);
  if (color !== undefined) style.setProperty("color", color);
  const bg = rgb(look.bg);
  if (bg !== undefined) style.setProperty("background-color", bg);
  if (look.bold !== undefined) style.setProperty("font-weight", look.bold ? "700" : "400");
  if (look.italic !== undefined) style.setProperty("font-style", look.italic ? "italic" : "normal");
  const lines: Array<[string, LinkLook["underline"]]> = [["underline", look.underline], ["overline", look.overline], ["line-through", look.strikethrough]];
  if (lines.some(([, value]) => value !== undefined)) {
    const on = lines.filter(([, value]) => value !== undefined && value !== false);
    style.setProperty("text-decoration-line", on.length === 0 ? "none" : on.map(([name]) => name).join(" "));
    // CSS draws every line of an element in one style: the first line's.
    const first = on[0]?.[1];
    if (typeof first === "string" && LINE_STYLES.has(first)) style.setProperty("text-decoration-style", first);
  }
  const decoration = rgb(look.decorationColor);
  if (decoration !== undefined) style.setProperty("text-decoration-color", decoration);
}

function setOrRemove(element: Element, name: string, value: string | undefined): void {
  if (value === undefined) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

/** Sets a link element's role, Tab stop, ARIA state and look from the engine's view of it. */
function dress(element: HTMLElement, view: LinkView): void {
  element.setAttribute("role", view.role);
  setOrRemove(element, "tabindex", view.tabStop ? "0" : undefined);
  setOrRemove(element, "aria-description", view.tooltip === "" ? undefined : view.tooltip);
  setOrRemove(element, "aria-disabled", view.disabled ? "true" : undefined);
  setOrRemove(element, "aria-checked", view.checked === undefined ? undefined : String(view.checked));
  setOrRemove(element, "aria-haspopup", view.hasMenu ? "menu" : undefined);
  paint(element, view.look);
}

/**
 * Makes the links a telnet game sends work on /connect. Owns the page's one link engine and its one tooltip,
 * and listens on the output for every link. Game text reaches the page only as text and checked attribute values.
 */
export class ConnectLinks {
  private readonly output: HTMLElement;
  private readonly page: LinkPage;
  private readonly engine: LinkEngine;
  private readonly tooltip: HTMLElement;
  /** The message each link was last seen in, so a redraw of its line is not seen again. */
  private readonly owners = new Map<string, string>();
  /** The link the tooltip is for. */
  private tipFor: HTMLElement | null = null;
  /** The link whose tooltip Escape dismissed; it stays hidden until the pointer leaves that link. */
  private dismissed: HTMLElement | null = null;
  private tipTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(output: HTMLElement, page: LinkPage) {
    this.output = output;
    this.page = page;
    this.engine = new LinkEngine({ onEffects: (effects) => this.apply(effects) });
    this.tooltip = document.createElement("div");
    this.tooltip.id = "connect-link-tooltip";
    this.tooltip.setAttribute("role", "tooltip");
    this.tooltip.hidden = true;
    output.after(this.tooltip);

    output.addEventListener("click", (e) => {
      const target = this.target(e.target, ACTIVATES);
      if (!target) return;
      e.preventDefault();
      this.activate(target);
    });
    output.addEventListener("keydown", (e) => {
      if (e.isComposing || (e.key !== "Enter" && e.key !== " ")) return;
      const link = this.target(e.target, ".osc-link[data-link]");
      if (!link) return;
      e.preventDefault();
      this.activate(link);
    });
    output.addEventListener("pointerover", (e) => {
      const link = this.target(e.target, ".osc-link[data-link]");
      if (!link || link === this.dismissed) return;
      if (link === this.tipFor && !this.tooltip.hidden) clearTimeout(this.tipTimer);
      else this.showTip(link, REST_MS);
    });
    output.addEventListener("pointerout", (e) => {
      const link = this.target(e.target, ".osc-link[data-link]");
      if (!link || (e.relatedTarget instanceof Node && link.contains(e.relatedTarget))) return;
      if (link === this.dismissed) this.dismissed = null;
      this.hideTip(LEAVE_MS);
    });
    output.addEventListener("focusin", (e) => {
      const link = this.target(e.target, ".osc-link[data-link]");
      if (link?.matches(":focus-visible")) this.showTip(link, 0);
    });
    output.addEventListener("focusout", (e) => {
      if (this.tipFor !== null && e.target === this.tipFor) this.hideTip(0);
    });
    this.tooltip.addEventListener("pointerenter", () => clearTimeout(this.tipTimer));
    this.tooltip.addEventListener("pointerleave", () => this.hideTip(0));
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.tooltip.hidden) return;
      this.dismissed = this.tipFor?.matches(":hover") ? this.tipFor : null;
      this.hideTip(0);
    });
  }

  /**
   * A message drew `root`'s content, with the link table `links`. `message` names the message, so that a link
   * redrawn by a later part or a replacing prompt is not seen again. Call it before the page trims scrollback.
   */
  drawn(root: Element, links: LinkTable, message: string): void {
    this.apply(this.engine.output());
    const lines = new Map<string, Set<Element>>();
    const elements: Array<{ key: string; element: HTMLElement }> = [];
    for (const element of root.querySelectorAll<HTMLElement>(".osc-link[data-link]")) {
      const key = element.dataset.link;
      if (key === undefined || !Object.hasOwn(links, key)) continue;
      elements.push({ key, element });
      const held = lines.get(key) ?? new Set<Element>();
      held.add(element.closest(SCROLLBACK_LINE) ?? element);
      lines.set(key, held);
    }
    for (const [key, held] of lines) {
      if (this.owners.get(key) === message) continue;
      this.owners.set(key, message);
      this.apply(this.engine.seen(key, links[key], held.size));
    }
    for (const { key, element } of elements) {
      const view = this.engine.view(key);
      if (view) dress(element, view);
    }
  }

  /** `block` is about to leave the scrollback: forget the links it alone still shows. */
  trimming(block: Element): void {
    const keys = new Set<string>();
    for (const element of block.querySelectorAll<HTMLElement>(".osc-link[data-link]")) {
      if (element.dataset.link !== undefined) keys.add(element.dataset.link);
    }
    const gone = [...keys].filter((key) =>
      [...this.output.querySelectorAll(`.osc-link[data-link="${CSS.escape(key)}"]`)].every((element) => block.contains(element)));
    this.engine.forget(gone);
    for (const key of gone) this.owners.delete(key);
    if (this.tipFor !== null && block.contains(this.tipFor)) this.hideTip(0);
  }

  /** The game ended a prompt with GA or EOR. */
  promptEnd(): void {
    this.apply(this.engine.promptEnd());
  }

  /** The player sent a line from the input line. */
  input(): void {
    this.apply(this.engine.input());
  }

  /** The connection closed. */
  close(): void {
    this.hideTip(0);
    this.apply(this.engine.close());
  }

  private target(from: EventTarget | null, selector: string): HTMLElement | null {
    const found = from instanceof Element ? from.closest<HTMLElement>(selector) : null;
    return found !== null && this.output.contains(found) ? found : null;
  }

  private activate(element: HTMLElement): void {
    const key = element.dataset.link;
    if (key !== undefined) this.apply(this.engine.activate(key));
  }

  private apply(effects: LinkEffect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case "send":
          this.page.send(effect.line);
          break;
        case "fill":
          this.page.fill(effect.text);
          break;
        case "open":
          if (effect.target === "web") window.open(effect.url, "_blank", "noopener,noreferrer");
          else {
            // Handed to the browser as a mail link is, from an element that is never in the page.
            const mail = document.createElement("a");
            mail.href = effect.url;
            mail.click();
          }
          break;
        case "redraw":
          for (const key of effect.keys) {
            const view = this.engine.view(key);
            if (!view) continue;
            for (const element of this.output.querySelectorAll<HTMLElement>(`.osc-link[data-link="${CSS.escape(key)}"]`)) dress(element, view);
          }
          break;
        case "menu":
          // Menus arrive with Task 13.
          break;
        case "hide":
        case "show":
          // Hiding and showing arrive with Task 14.
          break;
      }
    }
  }

  private showTip(link: HTMLElement, delay: number): void {
    clearTimeout(this.tipTimer);
    this.tipTimer = setTimeout(() => {
      const key = link.dataset.link;
      const text = key === undefined ? "" : (this.engine.view(key)?.tooltip ?? "");
      if (text === "" || !link.isConnected) {
        this.hideTip(0);
        return;
      }
      this.tipFor = link;
      this.tooltip.textContent = text;
      const box = link.getBoundingClientRect();
      this.tooltip.style.left = `${Math.round(box.left)}px`;
      this.tooltip.style.top = `${Math.round(box.bottom + 4)}px`;
      this.tooltip.hidden = false;
    }, delay);
  }

  private hideTip(delay: number): void {
    clearTimeout(this.tipTimer);
    const hide = () => {
      this.tooltip.hidden = true;
      this.tipFor = null;
    };
    if (delay === 0) hide();
    else this.tipTimer = setTimeout(hide, delay);
  }
}
