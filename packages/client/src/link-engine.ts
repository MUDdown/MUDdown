import type { LinkAction, LinkLook, LinkMenuItem, LinkRecord, LinkState } from "@muddown/shared";
import { describeAction, honestText, selectionCallback } from "@muddown/telnet";

export interface LinkClock { now(): number; setTimeout(run: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }
export type LinkEffect =
  | { kind: "send"; line: string }
  | { kind: "fill"; text: string }
  | { kind: "open"; target: "web" | "mail"; url: string }
  | { kind: "menu"; key: string }
  | { kind: "redraw"; keys: string[] }
  | { kind: "hide"; key: string; wholeline: boolean }
  | { kind: "show"; key: string };
export type LinkRole = "link" | "button" | "radio" | "checkbox" | "note";
export interface LinkPointer { hover?: boolean; active?: boolean; focus?: boolean; focusVisible?: boolean }
export interface LinkView {
  role: LinkRole; tabStop: boolean; tooltip: string; look: LinkLook;
  visited: boolean; disabled: boolean; checked?: boolean; hasMenu: boolean; covered: boolean; hidden: boolean;
}
export interface MenuView {
  title?: { text: string; look?: LinkLook };
  items: Array<{ kind: "item"; label: string; enabled: boolean; hint: string } | { kind: "separator" }>;
}

interface Entry {
  record: LinkRecord;
  lines: number;
  covered: boolean;
  visited: boolean;
  selected: boolean;
  hidden: boolean;
}

class TimerHandle {
  constructor(readonly id: ReturnType<typeof setTimeout>) {}
}

const realClock: LinkClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => new TimerHandle(setTimeout(run, ms)),
  clearTimeout: (handle) => {
    if (handle instanceof TimerHandle) clearTimeout(handle.id);
  },
};

function run(action: LinkAction): LinkEffect[] {
  switch (action.kind) {
    case "send":
      return [{ kind: "send", line: action.command }];
    case "prompt":
      return [{ kind: "fill", text: action.text }];
    case "web":
    case "mail":
      return [{ kind: "open", target: action.kind, url: action.url }];
    case "local":
      return [];
  }
}

function firstItem(menu: LinkMenuItem[]): { kind: "item"; label: string; action: LinkAction | null } | undefined {
  for (const item of menu) if (item.kind === "item") return item;
  return undefined;
}

/** Decides what activating a link does and how it looks, for one window. Holds no DOM. */
export class LinkEngine {
  private readonly links = new Map<string, Entry>();
  private readonly onEffects: (effects: LinkEffect[]) => void;
  private readonly clock: LinkClock;

  constructor(options: { onEffects: (effects: LinkEffect[]) => void; clock?: LinkClock }) {
    this.onEffects = options.onEffects;
    this.clock = options.clock ?? realClock;
  }

  /** A link was drawn, or drawn again on more lines. `lines` is how many lines of this message it covers. */
  seen(key: string, record: LinkRecord, lines: number): LinkEffect[] {
    const known = this.links.get(key);
    if (known) {
      known.lines = lines;
      return [];
    }
    const config = record.config;
    const selected = config?.selection?.selected === true;
    this.links.set(key, { record, lines, covered: config?.spoiler === true, visited: false, selected, hidden: false });
    if (!selected || !config?.selection?.exclusive) return [];
    const cleared = this.clearGroup(key, config.selection.group);
    return cleared.length > 0 ? [{ kind: "redraw", keys: cleared }] : [];
  }

  forget(keys: Iterable<string>): void {
    for (const key of keys) this.links.delete(key);
  }

  activate(key: string): LinkEffect[] {
    const entry = this.links.get(key);
    if (!entry) return [];
    const config = entry.record.config;
    // 1. A spoiler not yet revealed is revealed, and nothing else happens.
    if (entry.covered) {
      entry.covered = false;
      return [{ kind: "redraw", keys: [key] }];
    }
    // 2. A disabled link does nothing more.
    if (config?.disabled) return [];
    const redraw = [key];
    let action = entry.record.action;
    // 3. A selection changes state, and its callback replaces the command.
    const selection = config?.selection;
    if (selection) {
      entry.selected = !entry.selected || !selection.toggle;
      if (entry.selected && selection.exclusive) redraw.push(...this.clearGroup(key, selection.group));
      action = selectionCallback(action, entry.selected);
    }
    // 4. Visibility is not handled yet.
    // 5. The action runs, or the first menu item's; a local: link with a menu opens it.
    const effects: LinkEffect[] = [];
    if (config?.menu) {
      if (entry.record.action.kind === "local") effects.push({ kind: "menu", key });
      else {
        const first = firstItem(config.menu)?.action;
        if (first) effects.push(...run(first));
      }
    } else effects.push(...run(action));
    // 6. The link becomes visited.
    entry.visited = true;
    effects.push({ kind: "redraw", keys: redraw });
    return effects;
  }

  openMenu(key: string): LinkEffect[] {
    const entry = this.links.get(key);
    if (!entry) return [];
    if (entry.covered) {
      entry.covered = false;
      return [{ kind: "redraw", keys: [key] }];
    }
    const config = entry.record.config;
    if (config?.disabled || !config?.menu) return [];
    return [{ kind: "menu", key }];
  }

  menu(key: string): MenuView | null {
    const config = this.links.get(key)?.record.config;
    if (!config?.menu) return null;
    const items: MenuView["items"] = config.menu.map((item) =>
      item.kind === "separator"
        ? { kind: "separator" }
        : { kind: "item", label: honestText(item.label, "written"), enabled: item.action !== null, hint: item.action ? describeAction(item.action) : "" });
    if (!config.title) return { items };
    const text = honestText(config.title.text, "written");
    return { title: config.title.look ? { text, look: config.title.look } : { text }, items };
  }

  choose(key: string, item: number): LinkEffect[] {
    const entry = this.links.get(key);
    const config = entry?.record.config;
    if (!entry || entry.covered || config?.disabled || !config?.menu) return [];
    const chosen = config.menu[item];
    if (chosen?.kind !== "item" || !chosen.action) return [];
    entry.visited = true;
    return [...run(chosen.action), { kind: "redraw", keys: [key] }];
  }

  view(key: string, pointer: LinkPointer = {}): LinkView | null {
    const entry = this.links.get(key);
    if (!entry) return null;
    const { action, config } = entry.record;
    const selection = config?.selection;
    const hasMenu = config?.menu !== undefined;
    const disabled = config?.disabled === true;
    const hidesOnClick = config?.visibility !== undefined && config.visibility.action !== "reveal";
    const role: LinkRole = entry.covered ? "button"
      : selection ? (selection.exclusive ? "radio" : "checkbox")
      : action.kind !== "local" ? "link"
      : hasMenu || hidesOnClick ? "button"
      : "note";
    const view: LinkView = {
      role,
      tabStop: role !== "note" && !entry.hidden,
      tooltip: this.tooltip(entry),
      look: this.look(entry, pointer),
      visited: entry.visited,
      disabled,
      hasMenu,
      covered: entry.covered,
      hidden: entry.hidden,
    };
    if (selection) view.checked = entry.selected;
    return view;
  }

  /** Clears the other selected links of an exclusive group, giving their keys. */
  private clearGroup(key: string, group: string): string[] {
    const cleared: string[] = [];
    for (const [other, entry] of this.links) {
      if (other === key || !entry.selected || entry.record.config?.selection?.group !== group) continue;
      entry.selected = false;
      cleared.push(other);
    }
    return cleared;
  }

  private tooltip(entry: Entry): string {
    const { action, config } = entry.record;
    if (config?.tooltip !== undefined) return honestText(config.tooltip, "written");
    if (entry.covered) return "Click to reveal";
    if (!config?.menu) return describeAction(action);
    if (action.kind === "local") return "Click for menu";
    const first = firstItem(config.menu)?.action;
    return first ? `${describeAction(first)}. Right-click for menu` : "Right-click for menu";
  }

  /** Reading 13: the base style, then any-link, then the highest-priority state that applies and has a style. */
  private look(entry: Entry, pointer: LinkPointer): LinkLook {
    const style = entry.record.config?.style;
    if (!style) return {};
    const { states, ...base } = style;
    const applies: Record<LinkState, boolean> = {
      disabled: entry.record.config?.disabled === true,
      active: pointer.active === true,
      hover: pointer.hover === true,
      "focus-visible": pointer.focusVisible === true,
      focus: pointer.focus === true,
      selected: entry.selected,
      visited: entry.visited,
      link: !entry.visited,
      "any-link": false,
    };
    const order: LinkState[] = ["disabled", "active", "hover", "focus-visible", "focus", "selected", "visited", "link"];
    const state = order.find((name) => applies[name] && states?.[name] !== undefined);
    return { ...base, ...states?.["any-link"], ...(state ? states?.[state] : undefined) };
  }
}
