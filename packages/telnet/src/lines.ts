import type { Color, TextRun, TextStyle } from "@muddown/shared";
import type { AnsiEvent } from "./ansi.js";

export const MAX_LINE = 8192;

/**
 * `replaces: true` on a `prompt` means it supersedes the prompt already shown;
 * on a `line` it means this line completes the prompt already shown.
 */
export type LineEvent =
  | { kind: "line"; runs: TextRun[]; replaces: boolean }
  | { kind: "prompt"; runs: TextRun[]; replaces: boolean }
  | { kind: "bell" }
  | { kind: "osc"; code: number; data: string; lineStart: boolean }; // lineStart: no character has arrived since the line began or the last prompt mark

function colorEqual(a: Color | undefined, b: Color | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.kind === "palette") return b.kind === "palette" && a.index === b.index;
  return b.kind === "rgb" && a.r === b.r && a.g === b.g && a.b === b.b;
}

function styleEqual(a: TextStyle | undefined, b: TextStyle | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    colorEqual(a.fg, b.fg) &&
    colorEqual(a.bg, b.bg) &&
    a.bold === b.bold &&
    a.faint === b.faint &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.overline === b.overline &&
    a.inverse === b.inverse &&
    a.link === b.link
  );
}

function isHigh(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLow(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export class LineAssembler {
  private runs: TextRun[] = [];
  private length = 0;
  private changed = false;
  private shown = false;
  /** A prompt mark came after the last character. */
  private marked = false;

  push(events: AnsiEvent[]): LineEvent[] {
    const out: LineEvent[] = [];
    for (const e of events) {
      switch (e.kind) {
        case "text":
          this.append(e.text, e.style, out);
          break;
        case "tab": {
          this.append(" ".repeat(8 - (this.length % 8)), e.style, out);
          break;
        }
        case "newline":
          out.push(this.emit("line"));
          this.clear();
          break;
        case "bell":
          out.push({ kind: "bell" });
          break;
        case "osc":
          out.push({ kind: "osc", code: e.code, data: e.data, lineStart: this.length === 0 || this.marked });
          break;
      }
    }
    return out;
  }

  /** Called on GA/EOR from the server; `quiet()` is the caller's idle timer. */
  promptMark(): LineEvent[] {
    this.marked = true;
    return this.prompt();
  }

  quiet(): LineEvent[] {
    return this.prompt();
  }

  inputSent(): LineEvent[] {
    const out = this.prompt();
    this.clear();
    return out;
  }

  /** The prompt just shown is final: forget the unfinished line, so what follows starts a new one. */
  cut(): void {
    this.clear();
  }

  private prompt(): LineEvent[] {
    if (this.length === 0 || !this.changed) return [];
    const ev = this.emit("prompt");
    this.changed = false;
    this.shown = true;
    return [ev];
  }

  private emit(kind: "line" | "prompt"): LineEvent {
    const runs = this.runs.map((r) => (r.style ? { text: r.text, style: r.style } : { text: r.text }));
    return { kind, runs, replaces: this.shown };
  }

  private clear(): void {
    this.runs = [];
    this.length = 0;
    this.changed = false;
    this.shown = false;
    this.marked = false;
  }

  private append(text: string, style: TextStyle | undefined, out: LineEvent[]): void {
    let rest = text;
    while (rest.length > 0) {
      let cut = Math.min(rest.length, MAX_LINE - this.length);
      if (cut > 0 && cut < rest.length && isHigh(rest.charCodeAt(cut - 1)) && isLow(rest.charCodeAt(cut))) cut--;
      if (cut === 0) {
        out.push(this.emit("line"));
        this.clear();
        continue;
      }
      this.addRun(rest.slice(0, cut), style);
      rest = rest.slice(cut);
    }
  }

  private addRun(text: string, style: TextStyle | undefined): void {
    const last = this.runs[this.runs.length - 1];
    if (last && styleEqual(last.style, style)) last.text += text;
    else this.runs.push(style ? { text, style } : { text });
    this.length += text.length;
    this.changed = true;
    this.marked = false;
  }
}
