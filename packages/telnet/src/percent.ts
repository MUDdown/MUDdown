/** The number of bytes in the UTF-8 sequence a lead byte starts, or 0 when it cannot start one. */
function sequenceLength(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead >= 0xc2 && lead <= 0xdf) return 2;
  if (lead >= 0xe0 && lead <= 0xef) return 3;
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  return 0;
}

/** Decodes %XX triplets as UTF-8, one sequence at a time. A triplet that is not part of a valid sequence, and a lone %, stays as written. */
export function decodePercent(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const triplets = run.match(/%[0-9A-Fa-f]{2}/g) ?? [];
    let out = "";
    let i = 0;
    while (i < triplets.length) {
      const length = sequenceLength(parseInt(triplets[i]!.slice(1), 16));
      if (length > 0 && i + length <= triplets.length) {
        try {
          out += decodeURIComponent(triplets.slice(i, i + length).join(""));
          i += length;
          continue;
        } catch {
          // not a valid sequence: keep its first triplet as written
        }
      }
      out += triplets[i];
      i += 1;
    }
    return out;
  });
}
