import type {
  LineStyle, LinkAction, LinkColor, LinkConfig, LinkLook, LinkMenuItem, LinkSelection, LinkState, LinkStyle, LinkVisibility,
} from "@muddown/shared";
import { MAX_CONFIG_DEPTH, MAX_LINK_DELAY, MAX_MENU_ITEMS, type LinkFeature } from "./constants.js";
import { NAMED_COLORS } from "./link-colors.js";
import { CONTROL, readAction, schemeOf, type LinkContext } from "./link-action.js";
import { decodePercent } from "./percent.js";

type Json = { [name: string]: unknown };

const TOP_SHORT: Record<string, string> = {
  s: "style", t: "tooltip", m: "menu", ti: "title", v: "visibility", sp: "spoiler", d: "disabled", sel: "selection",
};
const PROPS_SHORT: Record<string, string> = {
  c: "color", b: "bold", i: "italic", u: "underline", o: "overline", st: "strikethrough", tdc: "text-decoration-color",
};
const STATE_SHORT: Record<string, string> = {
  d: "disabled", a: "active", h: "hover", fv: "focus-visible", f: "focus", sl: "selected", vi: "visited", l: "link", al: "any-link",
};
const STYLE_SHORT: Record<string, string> = { ...PROPS_SHORT, ...STATE_SHORT };
const TITLE_SHORT: Record<string, string> = { s: "style" };
const STATE_NAMES: readonly LinkState[] = ["disabled", "active", "hover", "focus-visible", "focus", "selected", "visited", "link", "any-link"];

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tooDeep(value: unknown, depth: number): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (depth > MAX_CONFIG_DEPTH) return true;
  for (const child of Object.values(value)) if (tooDeep(child, depth + 1)) return true;
  return false;
}

/** Renames short members to full names. A member written with its full name wins over its short name. */
function expand(source: Json, short: Record<string, string>): Json {
  const entries = new Map<string, unknown>();
  for (const [name, value] of Object.entries(source)) {
    if (Object.hasOwn(short, name)) entries.set(short[name]!, value);
  }
  for (const [name, value] of Object.entries(source)) {
    if (!Object.hasOwn(short, name)) entries.set(name, value);
  }
  return Object.fromEntries(entries);
}

function expandMember(source: Json, name: string, short: Record<string, string>): void {
  const value = source[name];
  if (isObject(value)) source[name] = expand(value, short);
}

function expandConfig(config: Json): Json {
  const top = expand(config, TOP_SHORT);
  expandMember(top, "style", STYLE_SHORT);
  const style = top["style"];
  if (isObject(style)) for (const state of STATE_NAMES) expandMember(style, state, PROPS_SHORT);
  expandMember(top, "title", TITLE_SHORT);
  const title = top["title"];
  if (isObject(title)) expandMember(title, "style", PROPS_SHORT);
  return top;
}

/** Parses a `config` value. Values are percent-decoded once, after the query is split into parameters, so `json` is decoded here. */
export function parseConfig(json: string, compact: boolean): { [name: string]: unknown } | null {
  let value: unknown;
  try {
    value = JSON.parse(decodePercent(json));
  } catch {
    return null;
  }
  if (!isObject(value) || tooDeep(value, 1)) return null;
  return compact ? expandConfig(value) : value;
}

export function readBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1 ? true : value === 0 ? false : undefined;
  if (typeof value === "string") {
    const text = value.toLowerCase();
    if (text === "true" || text === "1") return true;
    if (text === "false" || text === "0") return false;
  }
  return undefined;
}

function readPart(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(%?)$/.exec(text.trim());
  if (!match) return undefined;
  const number = Number(match[1]);
  if (match[2] === "%") return number > 100 ? undefined : Math.round((number * 255) / 100);
  return number > 255 ? undefined : Math.round(number);
}

export function readColor(value: unknown): LinkColor | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  const named = NAMED_COLORS.get(text);
  if (named) return { r: named[0], g: named[1], b: named[2] };
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const digits = hex[1]!.length === 3 ? [...hex[1]!].map((d) => d + d).join("") : hex[1]!;
    return { r: parseInt(digits.slice(0, 2), 16), g: parseInt(digits.slice(2, 4), 16), b: parseInt(digits.slice(4, 6), 16) };
  }
  const rgb = /^rgb\(([^,()]+),([^,()]+),([^,()]+)\)$/.exec(text);
  if (rgb) {
    const r = readPart(rgb[1]!);
    const g = readPart(rgb[2]!);
    const b = readPart(rgb[3]!);
    if (r !== undefined && g !== undefined && b !== undefined) return { r, g, b };
  }
  return undefined;
}

function readLine(value: unknown): LineStyle | false | undefined {
  const flag = readBoolean(value);
  if (flag !== undefined) return flag ? "solid" : false;
  if (typeof value !== "string") return undefined;
  const text = value.toLowerCase();
  return text === "wavy" || text === "dotted" || text === "dashed" ? text : "solid";
}

function readLook(source: Json): LinkLook {
  const look: LinkLook = {};
  const color = readColor(source["color"]);
  if (color) look.color = color;
  const bg = readColor(source["bg"]);
  if (bg) look.bg = bg;
  const bold = readBoolean(source["bold"]);
  if (bold !== undefined) look.bold = bold;
  const italic = readBoolean(source["italic"]);
  if (italic !== undefined) look.italic = italic;
  const underline = readLine(source["underline"]);
  if (underline !== undefined) look.underline = underline;
  const overline = readLine(source["overline"]);
  if (overline !== undefined) look.overline = overline;
  const strikethrough = readLine(source["strikethrough"]);
  if (strikethrough !== undefined) look.strikethrough = strikethrough;
  const decorationColor = readColor(source["text-decoration-color"]);
  if (decorationColor) look.decorationColor = decorationColor;
  return look;
}

function readStyle(value: unknown, context: LinkContext): LinkStyle | undefined {
  if (!context.features.has("OSC_HYPERLINKS_STYLE_BASIC") || !isObject(value)) return undefined;
  const style: LinkStyle = readLook(value);
  if (context.features.has("OSC_HYPERLINKS_STYLE_STATES")) {
    const states: Partial<Record<LinkState, LinkLook>> = {};
    for (const name of STATE_NAMES) {
      const state = value[name];
      if (!isObject(state)) continue;
      const look = readLook(state);
      if (Object.keys(look).length > 0) states[name] = look;
    }
    if (Object.keys(states).length > 0) style.states = states;
  }
  return Object.keys(style).length > 0 ? style : undefined;
}

function readTooltip(value: unknown, context: LinkContext): string | undefined {
  if (!context.features.has("OSC_HYPERLINKS_TOOLTIP")) return undefined;
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The action of a menu item: null when grayed out, undefined when the item is left out. */
function itemAction(uri: string, features: ReadonlySet<LinkFeature>): LinkAction | null | undefined {
  const scheme = schemeOf(uri);
  if (scheme === null) {
    return features.has("OSC_HYPERLINKS_SEND") && !CONTROL.test(uri) ? { kind: "send", command: uri } : null;
  }
  return scheme === "local" ? undefined : readAction(uri, features);
}

function readMenu(value: unknown, context: LinkContext): LinkMenuItem[] | undefined {
  if (!context.features.has("OSC_HYPERLINKS_MENU") || !Array.isArray(value)) return undefined;
  const menu: LinkMenuItem[] = [];
  for (const item of value) {
    if (menu.length >= MAX_MENU_ITEMS) break;
    if (item === "-") {
      menu.push({ kind: "separator" });
    } else if (isObject(item)) {
      for (const [label, uri] of Object.entries(item)) {
        if (menu.length >= MAX_MENU_ITEMS) break;
        if (typeof uri !== "string") continue;
        const action = itemAction(uri, context.features);
        if (action !== undefined) menu.push({ kind: "item", label, action });
      }
    }
  }
  return menu.some((item) => item.kind === "item") ? menu : undefined;
}

function readTitle(value: unknown, context: LinkContext): { text: string; look?: LinkLook } | undefined {
  if (typeof value === "string") return value === "" ? undefined : { text: value };
  if (!isObject(value)) return undefined;
  const text = value["text"];
  if (typeof text !== "string" || text === "") return undefined;
  const style = value["style"];
  const look = context.features.has("OSC_HYPERLINKS_STYLE_BASIC") && isObject(style) ? readLook(style) : {};
  return Object.keys(look).length > 0 ? { text, look } : { text };
}

function readDelay(value: unknown, fallback: number): number {
  return typeof value === "number" ? Math.min(MAX_LINK_DELAY, Math.max(0, value)) : fallback;
}

function readVisibilityAction(value: unknown): LinkVisibility["action"] | undefined {
  if (typeof value === "string") {
    const text = value.toLowerCase();
    return text === "conceal" || text === "reveal" || text === "reveal-then-conceal" ? text : undefined;
  }
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [first, second]: unknown[] = value;
  return typeof first === "string" && typeof second === "string" &&
    first.toLowerCase() === "reveal" && second.toLowerCase() === "conceal" ? "reveal-then-conceal" : undefined;
}

function readVisibility(value: unknown, context: LinkContext): LinkVisibility | undefined {
  if (!context.features.has("OSC_HYPERLINKS_VISIBILITY") || !isObject(value)) return undefined;
  const action = readVisibilityAction(value["action"]);
  if (action === undefined) return undefined;
  const visibility: LinkVisibility = {
    action,
    delay: readDelay(value["delay"], 0),
    wholeline: readBoolean(value["wholeline"]) ?? false,
  };
  const expire = value["expire"];
  if (isObject(expire)) {
    visibility.expire = {
      input: readBoolean(expire["input"]) ?? false,
      prompt: readBoolean(expire["prompt"]) ?? false,
      output: readBoolean(expire["output"]) ?? false,
      outputDelay: readDelay(expire["outputDelay"], 500),
    };
  }
  return visibility;
}

function readSelection(value: unknown, context: LinkContext): (LinkSelection & { disabled: boolean }) | undefined {
  if (!context.features.has("OSC_HYPERLINKS_SELECTION") || !isObject(value)) return undefined;
  const group = value["group"];
  const selectionValue = value["value"];
  if (typeof group !== "string" || typeof selectionValue !== "string") return undefined;
  return {
    group,
    value: selectionValue,
    exclusive: readBoolean(value["exclusive"]) ?? true,
    toggle: readBoolean(value["toggle"]) ?? true,
    selected: readBoolean(value["selected"]) ?? false,
    disabled: readBoolean(value["disabled"]) === true,
  };
}

export function checkConfig(source: { [name: string]: unknown }, context: LinkContext): LinkConfig | undefined {
  const config: LinkConfig = {};
  const style = readStyle(source["style"], context);
  if (style) config.style = style;
  const tooltip = readTooltip(source["tooltip"], context);
  if (tooltip !== undefined) config.tooltip = tooltip;
  const menu = readMenu(source["menu"], context);
  if (menu) {
    config.menu = menu;
    const title = readTitle(source["title"], context);
    if (title) config.title = title;
  }
  const visibility = readVisibility(source["visibility"], context);
  if (visibility) config.visibility = visibility;
  if (context.features.has("OSC_HYPERLINKS_SPOILER") && readBoolean(source["spoiler"]) === true) config.spoiler = true;
  if (context.features.has("OSC_HYPERLINKS_DISABLED") && readBoolean(source["disabled"]) === true) config.disabled = true;
  const selection = readSelection(source["selection"], context);
  if (selection) {
    const { disabled, ...rest } = selection;
    config.selection = rest;
    if (disabled) config.disabled = true;
  }
  return Object.keys(config).length > 0 ? config : undefined;
}
