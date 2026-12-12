import type { LinkAction, LinkLook, LinkMenuItem, LinkRecord, LinkState, LinkVisibility } from "@muddown/shared";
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
  /**
   * The change visibility still has to make: show a hidden link at its delay or an event; hide a showing
   * `conceal` link at an event or by activation; hide a shown `reveal-then-conceal` link by activation only.
   */
  pending: "show" | "hide" | "click" | null;
  /** When the link was seen, for `output`. */
  seenAt: number;
  /** Prompt ends since the link was seen. */
  prompts: number;
  timer: { handle: unknown } | null;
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

/** Whether an expire event can end the wait. */
function hasEvent(visibility: LinkVisibility): boolean {
  const expire = visibility.expire;
  return expire !== undefined && (expire.input || expire.prompt || expire.output);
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
  private enabled = true;
  private closed = false;
  private lastOutput = -Infinity;

  constructor(options: { onEffects: (effects: LinkEffect[]) => void; clock?: LinkClock }) {
    this.onEffects = options.onEffects;
    this.clock = options.clock ?? realClock;
  }

  /** A link was drawn, or drawn again on more lines. `lines` is how many lines of this message it covers. */
  seen(key: string, record: LinkRecord, lines: number): LinkEffect[] {
    const known = this.links.get(key);
    if (known) {
      // Drawn on more lines: only a link on a single line can hide or show.
      known.lines = lines;
      this.stopTimer(known);
      known.pending = null;
      if (!known.hidden) return [];
      known.hidden = false;
      return [{ kind: "show", key }];
    }
    const config = record.config;
    const selected = config?.selection?.selected === true;
    const entry: Entry = {
      record, lines, covered: config?.spoiler === true, visited: false, selected,
      hidden: false, pending: null, seenAt: this.clock.now(), prompts: 0, timer: null,
    };
    this.links.set(key, entry);
    const effects: LinkEffect[] = [];
    const visibility = config?.visibility;
    if (visibility && lines === 1 && !this.closed) {
      if (visibility.action === "conceal") entry.pending = "hide";
      else if (visibility.delay > 0 || hasEvent(visibility)) {
        // Reading 12: a link that arrives hidden keeps its space, even with wholeline.
        entry.hidden = true;
        entry.pending = "show";
        effects.push({ kind: "hide", key, wholeline: false });
        if (visibility.delay > 0) this.startTimer(key, entry, visibility.delay);
      } else if (visibility.action === "reveal-then-conceal") entry.pending = "click";
    }
    if (!selected || !config?.selection?.exclusive) return effects;
    const cleared = this.clearGroup(key, config.selection.group);
    if (cleared.length > 0) effects.push({ kind: "redraw", keys: cleared });
    return effects;
  }

  forget(keys: Iterable<string>): void {
    for (const key of keys) {
      const entry = this.links.get(key);
      if (entry) this.stopTimer(entry);
      this.links.delete(key);
    }
  }

  /** The player sent a line from the input line. */
  input(): LinkEffect[] {
    return this.expire((visibility) => visibility.expire?.input === true);
  }

  /** The game ended a prompt with GA or EOR. The first after a link is seen does not count for it. */
  promptEnd(): LinkEffect[] {
    return this.expire((visibility, entry) => {
      entry.prompts += 1;
      return visibility.expire?.prompt === true && entry.prompts >= 2;
    });
  }

  /**
   * Game text arrived. It counts for a link when the game was quiet for its outputDelay: that long since the last
   * output, and that long since the link was seen.
   */
  output(): LinkEffect[] {
    const now = this.clock.now();
    const quietSince = this.lastOutput;
    this.lastOutput = now;
    return this.expire((visibility, entry) =>
      visibility.expire?.output === true && now - Math.max(quietSince, entry.seenAt) >= visibility.expire.outputDelay);
  }

  /**
   * Turns links off or on. Links keep their look, timers and events, but do nothing while off, except that a
   * covered spoiler can still be revealed.
   */
  setEnabled(on: boolean): LinkEffect[] {
    if (this.closed) return [];
    this.enabled = on;
    return this.redrawAll();
  }

  /** The connection closed: links stop for good, timers stop and every link waiting to be shown is shown. */
  close(): LinkEffect[] {
    if (this.closed) return [];
    this.closed = true;
    this.enabled = false;
    const effects: LinkEffect[] = [];
    for (const [key, entry] of this.links) {
      this.stopTimer(entry);
      if (entry.pending === "show") {
        entry.hidden = false;
        effects.push({ kind: "show", key });
      }
      entry.pending = null;
    }
    return [...effects, ...this.redrawAll()];
  }

  activate(key: string): LinkEffect[] {
    const entry = this.links.get(key);
    if (!entry) return [];
    const config = entry.record.config;
    // A hidden link cannot be activated.
    if (entry.hidden) return [];
    // 1. A spoiler not yet revealed is revealed, and nothing else happens.
    if (entry.covered) {
      entry.covered = false;
      return [{ kind: "redraw", keys: [key] }];
    }
    // 2. A disabled link does nothing more. Nor does any link while links are off.
    if (config?.disabled || !this.enabled) return [];
    const redraw = [key];
    let action = entry.record.action;
    // 3. A selection changes state, and its callback replaces the command.
    const selection = config?.selection;
    if (selection) {
      entry.selected = !entry.selected || !selection.toggle;
      if (entry.selected && selection.exclusive) redraw.push(...this.clearGroup(key, selection.group));
      action = selectionCallback(action, entry.selected);
    }
    // 4. A conceal link starts its delay or hides at once; a shown reveal-then-conceal link hides.
    const effects: LinkEffect[] = [];
    const delay = config?.visibility?.delay ?? 0;
    if (entry.pending === "click" || (entry.pending === "hide" && delay === 0)) effects.push(...this.settle(key, entry));
    else if (entry.pending === "hide" && !entry.timer) this.startTimer(key, entry, delay);
    // 5. The action runs, or the first menu item's; a local: link with a menu opens it.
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
    if (!entry || entry.hidden) return [];
    if (entry.covered) {
      entry.covered = false;
      return [{ kind: "redraw", keys: [key] }];
    }
    const config = entry.record.config;
    if (config?.disabled || !config?.menu || !this.enabled) return [];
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
    if (!entry || entry.hidden || entry.covered || !this.enabled || config?.disabled || !config?.menu) return [];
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
      tabStop: role !== "note" && !entry.hidden && (this.enabled || entry.covered),
      tooltip: this.enabled ? this.tooltip(entry) : "",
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

  /** Runs the change an event makes on every link waiting for one that `counts`. */
  private expire(counts: (visibility: LinkVisibility, entry: Entry) => boolean): LinkEffect[] {
    const effects: LinkEffect[] = [];
    for (const [key, entry] of this.links) {
      const visibility = entry.record.config?.visibility;
      if (!visibility || (entry.pending !== "show" && entry.pending !== "hide")) continue;
      if (counts(visibility, entry)) effects.push(...this.settle(key, entry));
    }
    return effects;
  }

  /** Makes the change a link is waiting for: shows a hidden link, or hides a showing one. */
  private settle(key: string, entry: Entry): LinkEffect[] {
    this.stopTimer(entry);
    if (entry.pending === "show") {
      entry.hidden = false;
      entry.pending = entry.record.config?.visibility?.action === "reveal-then-conceal" ? "click" : null;
      return [{ kind: "show", key }];
    }
    entry.hidden = true;
    entry.pending = null;
    return [{ kind: "hide", key, wholeline: entry.record.config?.visibility?.wholeline === true }];
  }

  private startTimer(key: string, entry: Entry, ms: number): void {
    const timer = {
      handle: this.clock.setTimeout(() => {
        if (this.links.get(key) !== entry || entry.timer !== timer) return;
        this.onEffects(this.settle(key, entry));
      }, ms),
    };
    entry.timer = timer;
  }

  private stopTimer(entry: Entry): void {
    if (!entry.timer) return;
    this.clock.clearTimeout(entry.timer.handle);
    entry.timer = null;
  }

  private redrawAll(): LinkEffect[] {
    return this.links.size > 0 ? [{ kind: "redraw", keys: [...this.links.keys()] }] : [];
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
