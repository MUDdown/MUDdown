import type { LinkPresets, LinkRecord } from "@muddown/shared";
import { MAX_PRESETS } from "./constants.js";
import { configReserved, queryParts, readAction, schemeOf, type LinkContext } from "./link-action.js";
import { checkConfig, isObject, parseConfig } from "./link-config.js";
import { decodePercent } from "./percent.js";

export type { LinkContext } from "./link-action.js";

type Json = { [name: string]: unknown };

/** The first `config` parameter whose decoded value starts with `{`, as written. */
function configParameter(parts: readonly string[]): string | null {
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq) !== "config") continue;
    const value = part.slice(eq + 1);
    if (decodePercent(value).startsWith("{")) return value;
  }
  return null;
}

/** The decoded value of the first `preset` parameter that names something. */
function presetParameter(parts: readonly string[]): string | null {
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq) !== "preset") continue;
    const name = decodePercent(part.slice(eq + 1));
    if (name !== "") return name;
  }
  return null;
}

/** `over` merged into `base`: objects member by member, with `over` winning; arrays and other values replace. */
function merge(base: Json, over: Json): Json {
  const entries = new Map<string, unknown>(Object.entries(base));
  for (const [name, value] of Object.entries(over)) {
    const old = entries.get(name);
    entries.set(name, isObject(old) && isObject(value) ? merge(old, value) : value);
  }
  return Object.fromEntries(entries);
}

/** The name and configuration of a `preset:` URI, or null when it is not one or has no name. */
export function readPreset(uri: string, compact: boolean): { name: string; config: { [name: string]: unknown } } | null {
  if (!uri.startsWith("preset:")) return null;
  const parts = queryParts(uri, "preset");
  const rest = uri.slice("preset:".length);
  const q = rest.indexOf("?");
  const name = q < 0 ? rest : rest.slice(0, q);
  if (name === "") return null;
  const json = configParameter(parts);
  return { name, config: (json === null ? null : parseConfig(json, compact)) ?? {} };
}

/** A new table with the preset set. At MAX_PRESETS names a new name is ignored; an existing name is replaced. */
export function definePreset(presets: LinkPresets | undefined, name: string, config: { [name: string]: unknown }): LinkPresets {
  const table: { [name: string]: unknown } = Object.create(null);
  if (presets) for (const [key, value] of Object.entries(presets)) table[key] = value;
  if (Object.hasOwn(table, name) || Object.keys(table).length < MAX_PRESETS) table[name] = config;
  return table;
}

export function readLink(uri: string, context: LinkContext): LinkRecord | null {
  const scheme = schemeOf(uri);
  if (scheme === null) return null;
  const action = readAction(uri, context.features);
  if (action === null) return null;
  const parts = queryParts(uri, scheme);
  let source: Json | null = null;
  if (context.features.has("OSC_HYPERLINKS_PRESETS") && context.presets) {
    const name = presetParameter(parts);
    const preset = name !== null && Object.hasOwn(context.presets, name) ? context.presets[name] : undefined;
    if (isObject(preset)) source = preset;
  }
  const json = configReserved(context.features) ? configParameter(parts) : null;
  const own = json === null ? null : parseConfig(json, context.features.has("OSC_HYPERLINKS_COMPACT"));
  if (own) source = source ? merge(source, own) : own;
  const config = source === null ? undefined : checkConfig(source, context);
  return config === undefined ? { action } : { action, config };
}
