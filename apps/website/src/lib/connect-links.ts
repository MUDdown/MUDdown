import { LinkEngine } from "@muddown/client";
import type { LinkEffect, LinkPointer, LinkView, MarkdownPart } from "@muddown/client";
import { SCROLLBACK_LINE } from "./connect.js";

type LinkTable = MarkdownPart["links"];
type LinkLook = LinkView["look"];
type LinkColor = NonNullable<LinkLook["color"]>;

/** What the page does for a link: send a line the way a typed one is sent, and fill the input line. */
export interface LinkPage {
  send(line: string): void;
  fill(text: string): void;
  /** Says `text` in the page's polite live region. */
  announce(text: string): void;
}

/** Where a menu opens: at a point in the window, or below its link when null. */
type MenuPlace = { x: number; y: number } | null;

/** The elements a click or a key activates: a link, and a task's box, which carries its text's first link. */
const ACTIVATES = ".osc-link[data-link], .md-box[data-link]";
/** How long the pointer rests on a link before its tooltip shows. */
const REST_MS = 400;
/** How long the tooltip waits before hiding, so the pointer can move onto it. */
const LEAVE_MS = 150;
/** How long a touch rests on a link before its menu opens. */
const LONG_PRESS_MS = 500;
/** How far, in pixels, a touch may move and still open the menu. */
const LONG_PRESS_SLOP = 10;
/** Links that hide or show within this many milliseconds of the first are announced together, as one burst. */
const BURST_MS = 100;
const LINE_STYLES = new Set(["solid", "wavy", "dotted", "dashed"]);
/** The inline properties a link's look sets; each redraw clears them first. */
const LOOK_PROPERTIES = [
  "color", "background-color", "font-weight", "font-style",
  "text-decoration-line", "text-decoration-style", "text-decoration-color",
];

const isByte = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 255;
const rgb = (c: LinkColor | undefined): string | undefined =>
  c !== undefined && isByte(c.r) && isByte(c.g) && isByte(c.b) ? `rgb(${c.r}, ${c.g}, ${c.b})` : undefined;

/**
 * Sets a link's look as checked inline styles. A property the look sets wins over the text's own formatting inside
 * the link; one it leaves out keeps that formatting. A spoiler not yet revealed is one colour on its background.
 */
function paint(element: HTMLElement, look: LinkLook, covered: boolean): void {
  const style = element.style;
  for (const name of LOOK_PROPERTIES) style.removeProperty(name);
  const bg = rgb(look.bg) ?? (covered ? "var(--link-cover)" : undefined);
  const color = covered ? bg : rgb(look.color);
  if (color !== undefined) style.setProperty("color", color);
  if (bg !== undefined) style.setProperty("background-color", bg);
  if (look.bold !== undefined) style.setProperty("font-weight", look.bold ? "700" : "400");
  if (look.italic !== undefined) style.setProperty("font-style", look.italic ? "italic" : "normal");
  const lines: Array<[string, LinkLook["underline"]]> = [["underline", look.underline], ["overline", look.overline], ["line-through", look.strikethrough]];
  const anyLine = lines.some(([, value]) => value !== undefined);
  if (anyLine) {
    const on = lines.filter(([, value]) => value !== undefined && value !== false);
    style.setProperty("text-decoration-line", on.length === 0 ? "none" : on.map(([name]) => name).join(" "));
    // CSS draws every line of an element in one style: the first line's.
    const first = on[0]?.[1];
    if (typeof first === "string" && LINE_STYLES.has(first)) style.setProperty("text-decoration-style", first);
  }
  const decoration = rgb(look.decorationColor);
  if (decoration !== undefined) style.setProperty("text-decoration-color", decoration);
  element.classList.toggle("look-color", color !== undefined);
  element.classList.toggle("look-bg", bg !== undefined);
  element.classList.toggle("look-bold", look.bold !== undefined);
  element.classList.toggle("look-italic", look.italic !== undefined);
  element.classList.toggle("look-lines", anyLine);
}

/** Hides a spoiler's text from assistive technology until it is revealed, by wrapping it. */
function cover(element: HTMLElement, covered: boolean): void {
  const wrap = element.querySelector(":scope > .osc-cover");
  if (covered && wrap === null) {
    const span = document.createElement("span");
    span.className = "osc-cover";
    span.setAttribute("aria-hidden", "true");
    span.append(...element.childNodes);
    element.append(span);
  } else if (!covered && wrap !== null) wrap.replaceWith(...wrap.childNodes);
}

function setOrRemove(element: Element, name: string, value: string | undefined): void {
  if (value === undefined) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

/** Sets a link element's role, Tab stop, ARIA state and look from the engine's view of it. */
function dress(element: HTMLElement, view: LinkView): void {
  element.setAttribute("role", view.role);
  setOrRemove(element, "tabindex", view.tabStop ? "0" : undefined);
  setOrRemove(element, "aria-label", view.covered ? "Hidden text" : undefined);
  setOrRemove(element, "aria-description", view.tooltip === "" ? undefined : view.tooltip);
  setOrRemove(element, "aria-disabled", view.disabled ? "true" : undefined);
  setOrRemove(element, "aria-checked", view.checked === undefined ? undefined : String(view.checked));
  setOrRemove(element, "aria-haspopup", view.hasMenu ? "menu" : undefined);
  setOrRemove(element, "aria-hidden", view.hidden ? "true" : undefined);
  element.classList.toggle("osc-hidden", view.hidden);
  cover(element, view.covered);
  paint(element, view.look, view.covered);
}

/** The line a `wholeline` hide removes: a line of terminal text, or the smallest Markdown block holding the link. */
function lineOf(element: HTMLElement): Element {
  const line = element.closest(SCROLLBACK_LINE);
  // A list item's text is a line inside the item; the whole item goes.
  if (line?.classList.contains("md-item-text") && line.parentElement !== null) return line.parentElement;
  return line ?? element;
}

/**
 * Makes the links a telnet game sends work on /connect. Owns the page's one link engine, its one tooltip and its one
 * menu, and listens on the output for every link. Game text reaches the page only as text and checked attribute values.
 */
export class ConnectLinks {
  private readonly output: HTMLElement;
  private readonly page: LinkPage;
  private readonly engine: LinkEngine;
  private readonly tooltip: HTMLElement;
  private readonly menu: HTMLElement;
  /** The message each link was last seen in, so a redraw of its line is not seen again. */
  private readonly owners = new Map<string, string>();
  /** The link the tooltip is for. */
  private tipFor: HTMLElement | null = null;
  /** The link whose tooltip Escape dismissed; it stays hidden until the pointer leaves that link. */
  private dismissed: HTMLElement | null = null;
  private tipTimer: ReturnType<typeof setTimeout> | undefined;
  /** The link the open menu is for, and each of the menu's items with its place in the link's menu. */
  private menuFor: HTMLElement | null = null;
  private readonly rows = new Map<HTMLElement, number>();
  /** The keys of the link under the pointer and the link pressed, and the link element with focus. */
  private hovered: string | null = null;
  private pressed: string | null = null;
  private focused: HTMLElement | null = null;
  /** A touch resting on a link, which opens its menu when it rests long enough. */
  private longPress: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /** A long press opened a menu; the click its release makes does nothing. */
  private swallowClick = false;
  /** What the burst being gathered will announce: how many links hid, and the text of each link shown. */
  private news: { hidden: number; shown: string[] } = { hidden: 0, shown: [] };
  private newsTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(output: HTMLElement, page: LinkPage) {
    this.output = output;
    this.page = page;
    this.engine = new LinkEngine({ onEffects: (effects) => this.apply(effects) });
    this.tooltip = document.createElement("div");
    this.tooltip.id = "connect-link-tooltip";
    this.tooltip.setAttribute("role", "tooltip");
    this.tooltip.hidden = true;
    this.menu = document.createElement("div");
    this.menu.id = "connect-link-menu";
    this.menu.setAttribute("role", "menu");
    this.menu.hidden = true;
    output.after(this.tooltip, this.menu);

    output.addEventListener("click", (e) => {
      if (this.swallowClick) {
        this.swallowClick = false;
        e.preventDefault();
        return;
      }
      const target = this.target(e.target, ACTIVATES);
      if (!target) return;
      e.preventDefault();
      this.activate(target, e.detail === 0 ? null : { x: e.clientX, y: e.clientY });
    });
    output.addEventListener("keydown", (e) => {
      const menuKey = e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
      if (e.isComposing || (e.key !== "Enter" && e.key !== " " && !menuKey)) return;
      const link = this.target(e.target, ".osc-link[data-link]");
      if (!link) return;
      if (menuKey) {
        if (this.openMenu(link, null)) e.preventDefault();
        return;
      }
      e.preventDefault();
      this.activate(link, null);
    });
    output.addEventListener("contextmenu", (e) => {
      // Outside a link, or on a link with no menu, the browser's own menu shows.
      const link = this.target(e.target, ".osc-link[data-link]");
      if (link && this.openMenu(link, { x: e.clientX, y: e.clientY })) e.preventDefault();
    });
    output.addEventListener("pointerdown", (e) => {
      this.swallowClick = false;
      const link = this.target(e.target, ".osc-link[data-link]");
      if (!link) return;
      if (e.button === 0) this.set("pressed", link.dataset.link ?? null);
      if (e.pointerType !== "touch") return;
      this.endLongPress();
      const place = { x: e.clientX, y: e.clientY };
      const timer = setTimeout(() => {
        this.longPress = null;
        if (this.openMenu(link, place)) this.swallowClick = true;
      }, LONG_PRESS_MS);
      this.longPress = { ...place, timer };
    });
    output.addEventListener("pointerover", (e) => {
      const link = this.target(e.target, ".osc-link[data-link]");
      if (!link) return;
      this.set("hovered", link.dataset.link ?? null);
      if (link === this.dismissed) return;
      if (link === this.tipFor && !this.tooltip.hidden) clearTimeout(this.tipTimer);
      else this.showTip(link, REST_MS);
    });
    output.addEventListener("pointerout", (e) => {
      const link = this.target(e.target, ".osc-link[data-link]");
      if (!link || (e.relatedTarget instanceof Node && link.contains(e.relatedTarget))) return;
      this.set("hovered", null);
      if (link === this.dismissed) this.dismissed = null;
      this.hideTip(LEAVE_MS);
    });
    output.addEventListener("focusin", (e) => {
      const link = this.target(e.target, ".osc-link[data-link]");
      if (!link) return;
      this.focused = link;
      this.redraw(link.dataset.link === undefined ? [] : [link.dataset.link]);
      if (link.matches(":focus-visible")) this.showTip(link, 0);
    });
    output.addEventListener("focusout", (e) => {
      if (this.tipFor !== null && e.target === this.tipFor) this.hideTip(0);
      const focused = this.focused;
      if (focused === null || e.target !== focused) return;
      this.focused = null;
      this.redraw(focused.dataset.link === undefined ? [] : [focused.dataset.link]);
    });
    this.tooltip.addEventListener("pointerenter", () => clearTimeout(this.tipTimer));
    this.tooltip.addEventListener("pointerleave", () => this.hideTip(0));
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.tooltip.hidden) return;
      this.dismissed = this.tipFor?.matches(":hover") ? this.tipFor : null;
      this.hideTip(0);
    });
    document.addEventListener("pointermove", (e) => {
      const press = this.longPress;
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > LONG_PRESS_SLOP) this.endLongPress();
    });
    for (const type of ["pointerup", "pointercancel"]) {
      document.addEventListener(type, () => {
        this.endLongPress();
        this.set("pressed", null);
      });
    }
    // A press anywhere outside the menu closes it.
    document.addEventListener("pointerdown", (e) => {
      if (this.menuFor !== null && !(e.target instanceof Node && this.menu.contains(e.target))) this.closeMenu(false);
    }, true);

    this.menu.addEventListener("contextmenu", (e) => e.preventDefault());
    this.menu.addEventListener("click", (e) => {
      const row = e.target instanceof Element ? e.target.closest<HTMLElement>('[role="menuitem"]') : null;
      if (row) this.choose(row);
    });
    this.menu.addEventListener("keydown", (e) => {
      const rows = [...this.rows.keys()];
      const at = rows.findIndex((row) => row === document.activeElement);
      let next: number | undefined;
      switch (e.key) {
        case "ArrowDown":
          next = (at + 1) % rows.length;
          break;
        case "ArrowUp":
          next = at <= 0 ? rows.length - 1 : at - 1;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = rows.length - 1;
          break;
        case "Enter":
        case " ":
          if (at >= 0) this.choose(rows[at]);
          break;
        case "Escape":
        case "Tab":
          this.closeMenu(true);
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (next !== undefined) rows[next]?.focus();
    });
    this.menu.addEventListener("focusout", (e) => {
      if (e.relatedTarget instanceof Node && !this.menu.contains(e.relatedTarget)) this.closeMenu(false);
    });
  }

  /**
   * A message drew `root`'s content, with the link table `links`. `message` names the message, so that a link
   * redrawn by a later part or a replacing prompt is not seen again. Call it before the page trims scrollback.
   */
  drawn(root: Element, links: LinkTable, message: string): void {
    const lines = new Map<string, Set<Element>>();
    const elements = new Map<string, HTMLElement[]>();
    for (const element of root.querySelectorAll<HTMLElement>(".osc-link[data-link]")) {
      const key = element.dataset.link;
      if (key === undefined || !Object.hasOwn(links, key)) continue;
      elements.set(key, [...(elements.get(key) ?? []), element]);
      const held = lines.get(key) ?? new Set<Element>();
      held.add(element.closest(SCROLLBACK_LINE) ?? element);
      lines.set(key, held);
    }
    for (const [key, held] of lines) {
      if (this.owners.get(key) === message) continue;
      this.owners.set(key, message);
      // A link that arrives hidden is drawn hidden below; the player never saw it hide, so it is not announced.
      this.apply(this.engine.seen(key, links[key], held.size).filter((effect) => effect.kind !== "hide"));
    }
    for (const [key, found] of elements) this.dress(key, found);
  }

  /** `block` is about to leave the scrollback: forget the links it alone still shows. */
  trimming(block: Element): void {
    const keys = new Set<string>();
    for (const element of block.querySelectorAll<HTMLElement>(".osc-link[data-link]")) {
      if (element.dataset.link !== undefined) keys.add(element.dataset.link);
    }
    const gone = [...keys].filter((key) => [...this.elements(key)].every((element) => block.contains(element)));
    this.engine.forget(gone);
    for (const key of gone) this.owners.delete(key);
    if (this.tipFor !== null && block.contains(this.tipFor)) this.hideTip(0);
    if (this.menuFor !== null && block.contains(this.menuFor)) this.closeMenu(false);
  }

  /** A message from the game arrived. Call it for every one, before `drawn` for the links it draws. */
  arrived(): void {
    this.apply(this.engine.output());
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
    this.closeMenu(false);
    this.endLongPress();
    this.apply(this.engine.close());
  }

  private target(from: EventTarget | null, selector: string): HTMLElement | null {
    const found = from instanceof Element ? from.closest<HTMLElement>(selector) : null;
    return found !== null && this.output.contains(found) ? found : null;
  }

  private elements(key: string): NodeListOf<HTMLElement> {
    return this.output.querySelectorAll<HTMLElement>(`.osc-link[data-link="${CSS.escape(key)}"]`);
  }

  private activate(element: HTMLElement, place: MenuPlace): void {
    const key = element.dataset.link;
    if (key !== undefined) this.apply(this.engine.activate(key), { link: element, place });
  }

  /** The player asked for a link's menu. Says whether that did anything, so the browser's own menu shows if not. */
  private openMenu(link: HTMLElement, place: MenuPlace): boolean {
    const key = link.dataset.link;
    if (key === undefined) return false;
    const effects = this.engine.openMenu(key);
    this.apply(effects, { link, place });
    return effects.length > 0;
  }

  /** `from` is the link the player used, and where a menu it opens goes. */
  private apply(effects: LinkEffect[], from?: { link: HTMLElement; place: MenuPlace }): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case "send":
          this.page.send(effect.line);
          break;
        case "fill":
          this.page.fill(effect.text);
          break;
        case "open":
          // A web or mail address opens outside the game's tab, so a mail handler that is a website cannot unload the game.
          window.open(effect.url, "_blank", "noopener,noreferrer");
          break;
        case "redraw":
          this.redraw(effect.keys);
          break;
        case "menu":
          if (from) this.showMenu(effect.key, from.link, from.place);
          break;
        case "hide":
          this.hide(effect.key, effect.wholeline);
          break;
        case "show":
          this.show(effect.key);
          break;
      }
    }
  }

  /** Hides link `key`, keeping its space, or with `wholeline` removes each line that holds it. */
  private hide(key: string, wholeline: boolean): void {
    const elements = [...this.elements(key)];
    if (elements.length === 0) return;
    const lines = new Set(wholeline ? elements.map(lineOf) : elements);
    for (const line of lines) {
      if (this.tipFor !== null && line.contains(this.tipFor)) this.hideTip(0);
      if (this.menuFor !== null && line.contains(this.menuFor)) this.closeMenu(false);
      // Focus on a link that hides stays in the output rather than falling to the page.
      if (line.contains(document.activeElement)) this.output.focus({ preventScroll: true });
    }
    if (wholeline) {
      for (const line of lines) {
        this.trimming(line);
        line.remove();
      }
    } else this.redraw([key]);
    this.tell(1, "");
  }

  /** Shows link `key` again and announces its text. A link whose line was removed stays gone. */
  private show(key: string): void {
    const elements = [...this.elements(key)];
    const view = this.engine.view(key);
    if (elements.length === 0 || !view) return;
    this.dress(key, elements);
    // A spoiler not yet revealed is announced by its name, never by its text.
    this.tell(0, view.covered ? "Hidden text" : elements.map((element) => element.textContent ?? "").join(""));
  }

  /** Adds to the burst of news being gathered, and starts a burst if none is. */
  private tell(hidden: number, shown: string): void {
    this.news.hidden += hidden;
    if (shown !== "") this.news.shown.push(shown);
    if (this.newsTimer !== undefined) return;
    this.newsTimer = setTimeout(() => {
      this.newsTimer = undefined;
      const { hidden: count, shown: texts } = this.news;
      this.news = { hidden: 0, shown: [] };
      const said = count === 0 ? texts : [`${count} ${count === 1 ? "link" : "links"} hidden`, ...texts];
      if (said.length > 0) this.page.announce(said.join(". "));
    }, BURST_MS);
  }

  /** What the pointer and focus are doing to link `key`, for its look. */
  private pointer(key: string): LinkPointer {
    const focused = this.focused;
    const focus = focused !== null && focused.dataset.link === key;
    return { hover: this.hovered === key, active: this.pressed === key, focus, focusVisible: focus && focused.matches(":focus-visible") };
  }

  private set(which: "hovered" | "pressed", key: string | null): void {
    const old = this[which];
    if (old === key) return;
    this[which] = key;
    this.redraw([old, key].filter((k) => k !== null));
  }

  private redraw(keys: string[]): void {
    for (const key of keys) this.dress(key, this.elements(key));
  }

  /** Dresses `elements`, each drawing link `key`, from the engine's view of it under the pointer and focus. */
  private dress(key: string, elements: Iterable<HTMLElement>): void {
    const view = this.engine.view(key, this.pointer(key));
    if (!view) return;
    for (const element of elements) dress(element, view);
  }

  /** Fills the menu with link `key`'s title and items, as text, and opens it at `place` or below `link`. */
  private showMenu(key: string, link: HTMLElement, place: MenuPlace): void {
    const view = this.engine.menu(key);
    if (!view) return;
    this.closeMenu(false);
    this.hideTip(0);
    const menu = this.menu;
    if (view.title) {
      const title = document.createElement("div");
      title.id = "connect-link-menu-title";
      title.className = "link-menu-title";
      title.setAttribute("role", "none");
      title.textContent = view.title.text;
      if (view.title.look) paint(title, view.title.look, false);
      menu.append(title);
      menu.removeAttribute("aria-label");
      menu.setAttribute("aria-labelledby", title.id);
    } else {
      menu.removeAttribute("aria-labelledby");
      menu.setAttribute("aria-label", link.textContent ?? "");
    }
    view.items.forEach((item, index) => {
      if (item.kind === "separator") {
        const rule = document.createElement("div");
        rule.setAttribute("role", "separator");
        menu.append(rule);
        return;
      }
      const row = document.createElement("div");
      row.setAttribute("role", "menuitem");
      row.tabIndex = -1;
      const label = document.createElement("span");
      label.textContent = item.label;
      row.append(label);
      if (item.hint !== "") {
        // What the item does, shown beside a label that another player may have written.
        row.setAttribute("aria-description", item.hint);
        const hint = document.createElement("span");
        hint.className = "link-menu-hint";
        hint.setAttribute("aria-hidden", "true");
        hint.textContent = item.hint;
        row.append(hint);
      }
      if (!item.enabled) row.setAttribute("aria-disabled", "true");
      this.rows.set(row, index);
      menu.append(row);
    });
    this.menuFor = link;
    menu.hidden = false;
    const box = link.getBoundingClientRect();
    const size = menu.getBoundingClientRect();
    const x = place?.x ?? box.left;
    const y = place?.y ?? box.bottom;
    menu.style.left = `${Math.round(Math.max(0, Math.min(x, window.innerWidth - size.width)))}px`;
    menu.style.top = `${Math.round(Math.max(0, Math.min(y, window.innerHeight - size.height)))}px`;
    this.rows.keys().next().value?.focus();
  }

  /** Closes the menu, and with `refocus` puts focus back on its link. */
  private closeMenu(refocus: boolean): void {
    const link = this.menuFor;
    if (link === null) return;
    this.menuFor = null;
    if (refocus && link.isConnected) link.focus();
    this.rows.clear();
    this.menu.hidden = true;
    this.menu.replaceChildren();
  }

  private choose(row: HTMLElement): void {
    const index = this.rows.get(row);
    const key = this.menuFor?.dataset.link;
    if (index === undefined || key === undefined || row.getAttribute("aria-disabled") === "true") return;
    this.closeMenu(true);
    this.apply(this.engine.choose(key, index));
  }

  private endLongPress(): void {
    if (this.longPress) clearTimeout(this.longPress.timer);
    this.longPress = null;
  }

  private showTip(link: HTMLElement, delay: number): void {
    clearTimeout(this.tipTimer);
    this.tipTimer = setTimeout(() => {
      const key = link.dataset.link;
      const view = key === undefined ? null : this.engine.view(key);
      const text = view && !view.hidden ? view.tooltip : "";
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
