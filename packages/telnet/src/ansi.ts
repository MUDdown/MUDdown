import type { Color, LinkPresets, LinkRecord, TextStyle } from "@muddown/shared";
import type { LinkFeature } from "./constants.js";
import { definePreset, readLink, readPreset } from "./links.js";

export const MAX_OSC = 65536;
export const MAX_CSI = 256;

export type AnsiEvent =
  | { kind: "text"; text: string; style: TextStyle | undefined }
  | { kind: "newline" }
  | { kind: "tab"; style: TextStyle | undefined }
  | { kind: "bell" }
  | { kind: "osc"; code: number; data: string }
  | { kind: "link"; key: string; uri: string; record: LinkRecord | null }
  | { kind: "presets"; presets: LinkPresets };

type State = "ground" | "esc" | "skip" | "csi" | "osc" | "oscEsc";

const ESC = "\x1b";
const BEL = "\x07";
const SGR_PARAMS = /^[0-9;:]*$/;
const OSC_BODY = /^(\d+)(?:;([\s\S]*))?$/;

function cloneColor(c: Color): Color {
  return c.kind === "palette" ? { kind: "palette", index: c.index } : { kind: "rgb", r: c.r, g: c.g, b: c.b };
}

function cloneStyle(s: TextStyle | undefined): TextStyle | undefined {
  if (!s) return undefined;
  const out: TextStyle = { ...s };
  if (s.fg) out.fg = cloneColor(s.fg);
  if (s.bg) out.bg = cloneColor(s.bg);
  return out;
}

function byte(s: string | undefined): number | undefined {
  if (s === undefined || !/^\d+$/.test(s)) return undefined;
  const n = Number(s);
  return n <= 255 ? n : undefined;
}

function paletteColor(arg: string | undefined): Color | undefined {
  const index = byte(arg);
  return index === undefined ? undefined : { kind: "palette", index };
}

function rgbColor(r: string | undefined, g: string | undefined, b: string | undefined): Color | undefined {
  const rn = byte(r);
  const gn = byte(g);
  const bn = byte(b);
  return rn === undefined || gn === undefined || bn === undefined ? undefined : { kind: "rgb", r: rn, g: gn, b: bn };
}

/** Apply the parameters of one SGR sequence to a style; returns a new style, or undefined when none remain. */
function applySgr(current: TextStyle | undefined, params: string): TextStyle | undefined {
  let s: TextStyle = cloneStyle(current) ?? {};
  const groups = params.split(";").map((g) => g.split(":"));
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i] ?? [];
    const code = Number(group[0] || "0");
    if (code === 38 || code === 48 || code === 58) {
      let color: Color | undefined;
      if (group.length > 1) {
        const sub = group.slice(1);
        if (sub[0] === "5") color = paletteColor(sub[1]);
        else if (sub[0] === "2") {
          if (sub.length === 4) color = rgbColor(sub[1], sub[2], sub[3]);
          else if (sub.length >= 5) color = rgbColor(sub[2], sub[3], sub[4]);
        }
      } else {
        const kind = groups[i + 1]?.join(":");
        if (kind === "5") {
          color = paletteColor(groups[i + 2]?.join(":"));
          i += 2;
        } else if (kind === "2") {
          color = rgbColor(groups[i + 2]?.join(":"), groups[i + 3]?.join(":"), groups[i + 4]?.join(":"));
          i += 4;
        }
      }
      if (color) {
        if (code === 38) s.fg = color;
        else if (code === 48) s.bg = color;
      }
      continue;
    }
    if (code === 0) {
      s = {};
    } else if (code === 1) s.bold = true;
    else if (code === 2) s.faint = true;
    else if (code === 22) { delete s.bold; delete s.faint; }
    else if (code === 3) s.italic = true;
    else if (code === 23) delete s.italic;
    else if (code === 4) {
      if (group[1] === "0") delete s.underline;
      else s.underline = true;
    } else if (code === 21) s.underline = true;
    else if (code === 24) delete s.underline;
    else if (code === 7) s.inverse = true;
    else if (code === 27) delete s.inverse;
    else if (code === 9) s.strike = true;
    else if (code === 29) delete s.strike;
    else if (code === 53) s.overline = true;
    else if (code === 55) delete s.overline;
    else if (code >= 30 && code <= 37) s.fg = { kind: "palette", index: code - 30 };
    else if (code >= 90 && code <= 97) s.fg = { kind: "palette", index: code - 90 + 8 };
    else if (code === 39) delete s.fg;
    else if (code >= 40 && code <= 47) s.bg = { kind: "palette", index: code - 40 };
    else if (code >= 100 && code <= 107) s.bg = { kind: "palette", index: code - 100 + 8 };
    else if (code === 49) delete s.bg;
  }
  return Object.keys(s).length === 0 ? undefined : s;
}

export class AnsiParser {
  private state: State = "ground";
  private style: TextStyle | undefined = undefined;
  /**
   * The key of the open OSC 8 link. An SGR reset leaves it. Any OSC 8, whole or broken (abandoned, or with no
   * address), a `preset:` definition, `setLinks(false)` and RIS (ESC c) end it.
   */
  private link: string | undefined = undefined;
  private buf = "";
  private readonly features: ReadonlySet<LinkFeature> | undefined;
  private presets: LinkPresets | undefined = undefined;
  private linksOn = true;
  private keys = 0;

  constructor(options: { links?: ReadonlySet<LinkFeature> } = {}) {
    this.features = options.links;
  }

  /** Off: ends any open link, and a sequence that opens a link opens none. */
  setLinks(on: boolean): void {
    this.linksOn = on;
    if (!on) this.link = undefined;
  }

  private runStyle(): TextStyle | undefined {
    const s = cloneStyle(this.style);
    return this.link === undefined ? s : { ...s, link: this.link };
  }

  private openLink(uri: string, out: AnsiEvent[]): void {
    const features = this.features;
    const preset = features?.has("OSC_HYPERLINKS_PRESETS") ? readPreset(uri, features.has("OSC_HYPERLINKS_COMPACT")) : null;
    if (preset) {
      this.presets = definePreset(this.presets, preset.name, preset.config);
      out.push({ kind: "presets", presets: this.presets });
      return;
    }
    if (!this.linksOn) return;
    const key = `l${++this.keys}`;
    this.link = key;
    const context = features && this.presets ? { features, presets: this.presets } : features && { features };
    out.push({ kind: "link", key, uri, record: context ? readLink(uri, context) : null });
  }

  push(text: string): AnsiEvent[] {
    const out: AnsiEvent[] = [];
    let run = "";
    const flush = (): void => {
      if (run) {
        out.push({ kind: "text", text: run, style: this.runStyle() });
        run = "";
      }
    };

    const ground = (ch: string): void => {
      const c = ch.charCodeAt(0);
      if (ch === ESC) this.state = "esc";
      else if (ch === "\n") { flush(); out.push({ kind: "newline" }); }
      else if (ch === "\t") { flush(); out.push({ kind: "tab", style: this.runStyle() }); }
      else if (ch === BEL) { flush(); out.push({ kind: "bell" }); }
      else if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return;
      else run += ch;
    };

    const afterEsc = (ch: string): void => {
      this.buf = "";
      if (ch === "[") this.state = "csi";
      else if (ch === "]") this.state = "osc";
      else if (ch === "(" || ch === ")" || ch === "*" || ch === "+") this.state = "skip";
      else if (ch === "c") {
        flush();
        this.style = undefined;
        this.link = undefined;
        this.state = "ground";
      } else if (ch.charCodeAt(0) < 0x20 && ch !== ESC) {
        this.state = "ground";
        ground(ch);
      } else this.state = "ground";
    };

    /** Drops an unfinished OSC. One that was an OSC 8 still ends the open link. */
    const abandonOsc = (): void => {
      if (/^0*8(?:;|$)/.test(this.buf)) {
        flush();
        this.link = undefined;
      }
      this.buf = "";
    };

    const finishOsc =(): void => {
      const m = OSC_BODY.exec(this.buf);
      this.buf = "";
      this.state = "ground";
      if (m) {
        flush();
        const code = Number(m[1]);
        const data = m[2] ?? "";
        if (code === 8) {
          this.link = undefined;
          const sep = data.indexOf(";");
          out.push({ kind: "osc", code, data });
          const uri = sep < 0 ? "" : data.slice(sep + 1);
          if (uri !== "") this.openLink(uri, out);
          return;
        }
        out.push({ kind: "osc", code, data });
      }
    };

    for (const ch of text) {
      switch (this.state) {
        case "ground":
          ground(ch);
          break;
        case "esc":
          afterEsc(ch);
          break;
        case "skip":
          this.state = "ground";
          if (ch.charCodeAt(0) < 0x20 && ch !== ESC) ground(ch);
          break;
        case "csi": {
          const c = ch.charCodeAt(0);
          if (c >= 0x40 && c <= 0x7e) {
            const params = this.buf;
            this.buf = "";
            this.state = "ground";
            if (ch === "m" && SGR_PARAMS.test(params)) {
              flush();
              this.style = applySgr(this.style, params);
            }
          } else if (c < 0x20 || c > 0x7e || this.buf.length >= MAX_CSI) {
            this.buf = "";
            this.state = "ground";
            ground(ch);
          } else this.buf += ch;
          break;
        }
        case "osc":
          if (ch === BEL) finishOsc();
          else if (ch === ESC) this.state = "oscEsc";
          else if (ch === "\n" || this.buf.length >= MAX_OSC) {
            abandonOsc();
            this.state = "ground";
            ground(ch);
          } else this.buf += ch;
          break;
        case "oscEsc":
          if (ch === "\\") finishOsc();
          else {
            abandonOsc();
            afterEsc(ch);
          }
          break;
      }
    }
    flush();
    return out;
  }
}
