import type { LinkAction, LinkPresets } from "@muddown/shared";
import { LINK_FEATURES, type LinkFeature } from "./constants.js";
import { decodePercent } from "./percent.js";

export interface LinkContext { features: ReadonlySet<LinkFeature>; presets?: LinkPresets }

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
export const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const MAIL_FIELDS = ["to", "cc", "bcc", "subject", "body"] as const;
const MAIL_FIELD_NAMES = new Set<string>(MAIL_FIELDS);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const MAIL_RECIPIENTS = new Set<string>(["to", "cc", "bcc"]);
const WEB_SCHEMES = new Set<string>(["http", "https", "mailto"]);

const CONFIG_FEATURES: readonly LinkFeature[] = LINK_FEATURES.slice(
  LINK_FEATURES.indexOf("OSC_HYPERLINKS_STYLE_BASIC"),
  LINK_FEATURES.indexOf("OSC_HYPERLINKS_COMPACT") + 1,
);

/** The scheme of a URI in lower case, or null when it has none. Scheme names are read in any letter case (RFC 3986 §3.1). */
export function schemeOf(uri: string): string | null {
  return SCHEME.exec(uri)?.[1]?.toLowerCase() ?? null;
}

/** Whether `config` is a reserved parameter: any variable from STYLE_BASIC to COMPACT is reported. */
export function configReserved(features: ReadonlySet<LinkFeature>): boolean {
  return CONFIG_FEATURES.some((feature) => features.has(feature));
}

function reservedNames(features: ReadonlySet<LinkFeature>): ReadonlySet<string> {
  const reserved = new Set<string>();
  if (configReserved(features)) reserved.add("config");
  if (features.has("OSC_HYPERLINKS_PRESETS")) reserved.add("preset");
  return reserved;
}

/**
 * The query of a URI, as start and end offsets: after its first `?`. Web and mail addresses end it at
 * the first `#` after it, and have none when a `#` comes first; on other schemes `#` is part of the query.
 * `config` and `preset` are read from here; the mail action reads its own fields from the first `?` to the end of the URI, `#` included.
 */
function queryBounds(uri: string, fragments: boolean): { start: number; end: number } | null {
  const q = uri.indexOf("?");
  if (q < 0) return null;
  if (!fragments) return { start: q + 1, end: uri.length };
  const hash = uri.indexOf("#");
  if (hash >= 0 && hash < q) return null;
  return { start: q + 1, end: hash < 0 ? uri.length : hash };
}

/** The parameters of a URI's query, as written. */
export function queryParts(uri: string, scheme: string): string[] {
  const bounds = queryBounds(uri, WEB_SCHEMES.has(scheme));
  return bounds ? uri.slice(bounds.start, bounds.end).split("&") : [];
}

function parameterName(part: string): string {
  const eq = part.indexOf("=");
  return eq < 0 ? part : part.slice(0, eq);
}

function withoutReserved(uri: string, reserved: ReadonlySet<string>): string {
  const bounds = queryBounds(uri, true);
  if (!bounds) return uri;
  const parts = uri.slice(bounds.start, bounds.end).split("&");
  const kept = parts.filter((part) => !reserved.has(parameterName(part)));
  if (kept.length === parts.length) return uri;
  const head = uri.slice(0, bounds.start - 1);
  return head + (kept.length > 0 ? `?${kept.join("&")}` : "") + uri.slice(bounds.end);
}

function commandOf(rest: string): string | null {
  const q = rest.indexOf("?");
  const text = decodePercent(q < 0 ? rest : rest.slice(0, q));
  return CONTROL.test(text) ? null : text;
}

/** A web action whose address is the parsed `URL.href`, so what is shown is what the browser opens. */
function webAction(uri: string): LinkAction | null {
  if (/[\u0000- \u007f]/.test(uri) || !/^https?:\/\//i.test(uri)) return null;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  return url.host === "" ? null : { kind: "web", url: url.href };
}

/** A list of addresses, encoded with `,` and `@` left as written (RFC 6068 allows both). */
function encodeAddresses(list: string): string {
  return encodeURIComponent(list).replace(/%2C/gi, ",").replace(/%40/gi, "@");
}

function mailAction(rest: string): LinkAction | null {
  const q = rest.indexOf("?");
  const path = decodePercent(q < 0 ? rest : rest.slice(0, q));
  const fields = new Map<string, string>();
  if (q >= 0) {
    for (const part of rest.slice(q + 1).split("&")) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      const name = part.slice(0, eq).toLowerCase();
      if (!MAIL_FIELD_NAMES.has(name) || fields.has(name)) continue;
      fields.set(name, decodePercent(part.slice(eq + 1)));
    }
  }
  if (/[?&#]/.test(path) || CONTROL.test(path) || LONE_SURROGATE.test(path)) return null;
  let recipients = path !== "";
  for (const name of MAIL_RECIPIENTS) {
    const value = fields.get(name);
    if (value === undefined) continue;
    if (/[?&#]/.test(value) || CONTROL.test(value)) return null;
    if (value !== "") recipients = true;
  }
  for (const value of fields.values()) if (LONE_SURROGATE.test(value)) return null;
  if (!recipients) return null;
  const query = MAIL_FIELDS.flatMap((name) => {
    const value = fields.get(name);
    if (value === undefined) return [];
    return [`${name}=${MAIL_RECIPIENTS.has(name) ? encodeAddresses(value) : encodeURIComponent(value)}`];
  });
  return { kind: "mail", url: `mailto:${encodeAddresses(path)}${query.length > 0 ? `?${query.join("&")}` : ""}` };
}

/** The action of a URI with a scheme, or null when the scheme is not supported or the URI cannot be used. */
export function readAction(uri: string, features: ReadonlySet<LinkFeature>): LinkAction | null {
  const scheme = schemeOf(uri);
  if (scheme === null) return null;
  const rest = uri.slice(scheme.length + 1);
  switch (scheme) {
    case "send": {
      if (!features.has("OSC_HYPERLINKS_SEND")) return null;
      const command = commandOf(rest);
      return command === null ? null : { kind: "send", command };
    }
    case "prompt": {
      if (!features.has("OSC_HYPERLINKS_PROMPT")) return null;
      const text = commandOf(rest);
      return text === null ? null : { kind: "prompt", text };
    }
    case "local":
      return features.has("OSC_HYPERLINKS_LOCAL") ? { kind: "local" } : null;
    case "http":
    case "https":
      return features.has("OSC_HYPERLINKS") ? webAction(withoutReserved(uri, reservedNames(features))) : null;
    case "mailto":
      return features.has("OSC_HYPERLINKS") ? mailAction(rest) : null;
    default:
      return null;
  }
}
