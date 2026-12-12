import type { LinkRecord } from "@muddown/shared";
import { configReserved, queryParts, readAction, schemeOf, type LinkContext } from "./link-action.js";
import { checkConfig, parseConfig } from "./link-config.js";
import { decodePercent } from "./percent.js";

export type { LinkContext } from "./link-action.js";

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

export function readLink(uri: string, context: LinkContext): LinkRecord | null {
  const scheme = schemeOf(uri);
  if (scheme === null) return null;
  const action = readAction(uri, context.features);
  if (action === null) return null;
  const json = configReserved(context.features) ? configParameter(queryParts(uri, scheme)) : null;
  const parsed = json === null ? null : parseConfig(json, context.features.has("OSC_HYPERLINKS_COMPACT"));
  const config = parsed === null ? undefined : checkConfig(parsed, context);
  return config === undefined ? { action } : { action, config };
}
