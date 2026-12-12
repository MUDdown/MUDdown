import type { LinkAction, LinkPresets, LinkRecord } from "@muddown/shared";
import type { LinkFeature } from "./constants.js";

export interface LinkContext { features: ReadonlySet<LinkFeature>; presets?: LinkPresets }

const SCHEME = /^([a-z][a-z0-9+.-]*):/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const MAIL_FIELDS = ["to", "cc", "bcc", "subject", "body"] as const;
const MAIL_FIELD_NAMES = new Set<string>(MAIL_FIELDS);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const MAIL_RECIPIENTS = new Set<string>(["to", "cc", "bcc"]);

/** Decodes each maximal run of %XX triplets as UTF-8. A run that is not valid UTF-8, and a lone %, stays as written. */
export function decodePercent(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

function commandOf(rest: string): string | null {
  const q = rest.indexOf("?");
  const text = decodePercent(q < 0 ? rest : rest.slice(0, q));
  return CONTROL.test(text) ? null : text;
}

function webAction(uri: string): LinkAction | null {
  if (/[\u0000- \u007f]/.test(uri)) return null;
  let host: string;
  try {
    host = new URL(uri).host;
  } catch {
    return null;
  }
  return host === "" ? null : { kind: "web", url: uri };
}

function encodeAddresses(list: string): string {
  return encodeURIComponent(list).replace(/%2C/gi, ",");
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

export function readLink(uri: string, context: LinkContext): LinkRecord | null {
  const match = SCHEME.exec(uri);
  if (!match) return null;
  const rest = uri.slice(match[0].length);
  const has = (feature: LinkFeature): boolean => context.features.has(feature);
  let action: LinkAction | null = null;
  switch (match[1]) {
    case "send": {
      if (!has("OSC_HYPERLINKS_SEND")) return null;
      const command = commandOf(rest);
      action = command === null ? null : { kind: "send", command };
      break;
    }
    case "prompt": {
      if (!has("OSC_HYPERLINKS_PROMPT")) return null;
      const text = commandOf(rest);
      action = text === null ? null : { kind: "prompt", text };
      break;
    }
    case "local":
      action = has("OSC_HYPERLINKS_LOCAL") ? { kind: "local" } : null;
      break;
    case "http":
    case "https":
      action = has("OSC_HYPERLINKS") ? webAction(uri) : null;
      break;
    case "mailto":
      action = has("OSC_HYPERLINKS") ? mailAction(rest) : null;
      break;
  }
  return action === null ? null : { action };
}
