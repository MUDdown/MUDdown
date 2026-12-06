import type { Encoding } from "./negotiator.js";

/** Whole sequence length, and the allowed range of the second byte only, for a UTF-8 lead byte; null if it cannot lead. */
function leadInfo(b: number): { len: number; lo: number; hi: number } | null {
  if (b >= 0xc2 && b <= 0xdf) return { len: 2, lo: 0x80, hi: 0xbf };
  if (b === 0xe0) return { len: 3, lo: 0xa0, hi: 0xbf };
  if (b === 0xed) return { len: 3, lo: 0x80, hi: 0x9f };
  if (b >= 0xe1 && b <= 0xef) return { len: 3, lo: 0x80, hi: 0xbf };
  if (b === 0xf0) return { len: 4, lo: 0x90, hi: 0xbf };
  if (b === 0xf4) return { len: 4, lo: 0x80, hi: 0x8f };
  if (b >= 0xf1 && b <= 0xf3) return { len: 4, lo: 0x80, hi: 0xbf };
  return null;
}

export class TolerantDecoder {
  private current: Encoding;
  private held: number[] = [];
  private released = "";

  constructor(encoding: Encoding = "utf-8") {
    this.current = encoding;
  }

  get encoding(): Encoding {
    return this.current;
  }

  /** Release held bytes as Latin-1 and return them with anything already released. */
  flush(): string {
    const out = this.released + String.fromCharCode(...this.held);
    this.held = [];
    this.released = "";
    return out;
  }

  setEncoding(encoding: Encoding): void {
    if (encoding === "latin1") {
      this.released += String.fromCharCode(...this.held);
      this.held = [];
    }
    this.current = encoding;
  }

  decode(bytes: Uint8Array): string {
    let out = this.released;
    this.released = "";
    if (this.current === "latin1") {
      for (const b of bytes) out += String.fromCharCode(b);
      return out;
    }
    const buf = this.held.length > 0 ? Uint8Array.from([...this.held, ...bytes]) : bytes;
    this.held = [];
    let i = 0;
    while (i < buf.length) {
      const b = buf[i]!;
      if (b < 0x80) {
        out += String.fromCharCode(b);
        i++;
        continue;
      }
      const info = leadInfo(b);
      if (info === null) {
        out += String.fromCharCode(b);
        i++;
        continue;
      }
      // Check the continuation bytes present so far.
      let n = 1;
      let valid = true;
      while (n < info.len && i + n < buf.length) {
        const c = buf[i + n]!;
        const ok = n === 1 ? c >= info.lo && c <= info.hi : c >= 0x80 && c <= 0xbf;
        if (!ok) {
          valid = false;
          break;
        }
        n++;
      }
      if (!valid) {
        out += String.fromCharCode(b);
        i++;
      } else if (n < info.len) {
        this.held = Array.from(buf.subarray(i));
        break;
      } else {
        let cp = b & (0xff >> (info.len + 1));
        for (let k = 1; k < info.len; k++) cp = (cp << 6) | (buf[i + k]! & 0x3f);
        out += String.fromCodePoint(cp);
        i += info.len;
      }
    }
    return out;
  }
}

export function encodeLine(text: string, encoding: Encoding): Uint8Array {
  if (encoding === "utf-8") {
    const body = new TextEncoder().encode(text);
    const out = new Uint8Array(body.length + 2);
    out.set(body);
    out.set([13, 10], body.length);
    return out;
  }
  const bytes: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp > 0xff) bytes.push(0x3f);
    else if (cp === 0xff) bytes.push(0xff, 0xff);
    else bytes.push(cp);
  }
  bytes.push(13, 10);
  return Uint8Array.from(bytes);
}
