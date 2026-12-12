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
