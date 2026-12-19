import type { LinkAction } from "@muddown/shared";
import { decodePercent } from "./percent.js";

const ESCAPE_TARGET = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu;
const ESCAPE_WRITTEN = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u2069\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E001F}]/gu;

/** Text with the listed invisible and direction characters shown as \u{…}. "written" keeps U+200C, U+200D and the tag characters. */
export function honestText(text: string, kind: "target" | "written"): string {
  return text.replace(kind === "target" ? ESCAPE_TARGET : ESCAPE_WRITTEN, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`);
}

/** What activating does, with the command or address in its honest form. "" for a local action. */
export function describeAction(action: LinkAction): string {
  switch (action.kind) {
    case "send":
      return action.command === "" ? "Send an empty line" : `Send: ${honestText(action.command, "target")}`;
    case "prompt":
      return `Prompt: ${honestText(action.text, "target")}`;
    case "web":
      return `Open browser to: ${honestText(action.url, "target")}`;
    case "mail": {
      const rest = action.url.replace(/^mailto:/i, "");
      const q = rest.indexOf("?");
      const shown = (value: string) => honestText(decodePercent(value), "target");
      const to = q === 0 || rest === "" ? [] : [shown(q < 0 ? rest : rest.slice(0, q))];
      const cc: string[] = [];
      const bcc: string[] = [];
      if (q >= 0) {
        for (const part of rest.slice(q + 1).split("&")) {
          const eq = part.indexOf("=");
          if (eq < 0) continue;
          const name = decodePercent(part.slice(0, eq)).toLowerCase();
          const list = name === "to" ? to : name === "cc" ? cc : name === "bcc" ? bcc : null;
          list?.push(shown(part.slice(eq + 1)));
        }
      }
      let text = to.length > 0 ? `Write an email to: ${to.join(", ")}` : "Write an email";
      if (cc.length > 0) text += `; cc: ${cc.join(", ")}`;
      if (bcc.length > 0) text += `; bcc: ${bcc.join(", ")}`;
      return text;
    }
    case "local":
      return "";
  }
}

function encode(text: string): string {
  return encodeURIComponent(text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\u{FFFD}"));
}

function withSelected(text: string, selected: boolean): string {
  const q = text.indexOf("?");
  const base = q < 0 ? text : text.slice(0, q);
  const params: string[] = [];
  if (q >= 0) {
    for (const part of text.slice(q + 1).split("&")) {
      if (part === "") continue;
      const eq = part.indexOf("=");
      const name = decodePercent(eq < 0 ? part : part.slice(0, eq));
      if (name === "selected") continue;
      params.push(eq < 0 ? encode(name) : `${encode(name)}=${encode(decodePercent(part.slice(eq + 1)))}`);
    }
  }
  params.push(`selected=${selected}`);
  return `${base}?${params.join("&")}`;
}

/**
 * The action a selection link runs: the command with `selected=true|false` added to its query, which is percent-encoded
 * again, and any earlier `selected` parameter replaced. Other kinds are returned unchanged.
 */
export function selectionCallback(action: LinkAction, selected: boolean): LinkAction {
  if (action.kind === "send") return { kind: "send", command: withSelected(action.command, selected) };
  if (action.kind === "prompt") return { kind: "prompt", text: withSelected(action.text, selected) };
  return action;
}
