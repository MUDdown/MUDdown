const EXEMPT_BOOT_LINES: ReadonlySet<string> = new Set([
  "No OAuth/OIDC providers configured — players will connect as anonymous guests.",
  "Set DISCORD_CLIENT_ID/SECRET, GITHUB_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/SECRET, or GOOGLE_CLIENT_ID/SECRET to enable authentication.",
]);

/** A copy of pattern without the g and y flags, so test() keeps no lastIndex state between lines. */
export function statelessPattern(pattern: RegExp): RegExp {
  return pattern.global || pattern.sticky ? new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")) : pattern;
}

export class StderrWatch {
  private partial = "";
  private booted = false;
  private readonly bootLines: string[] = [];
  private pending: string[] = [];
  private readonly seen: string[] = [];
  private patterns: RegExp[] = [];
  private readonly listeners = new Set<(line: string) => void>();

  /** Feed raw stderr chunks; lines are split on \n, blank lines dropped. */
  push(chunk: string): void {
    const parts = (this.partial + chunk).split("\n");
    this.partial = parts.pop() ?? "";
    for (const line of parts) {
      if (line.trim() === "") continue;
      this.seen.push(line);
      for (const listener of this.listeners) listener(line);
      if (!this.booted) this.bootLines.push(line);
      else if (EXEMPT_BOOT_LINES.has(line)) continue;
      else if (!this.patterns.some((p) => p.test(line))) this.pending.push(line);
    }
  }

  /** Call listener with every non-blank line pushed from now on. Returns an unsubscribe function. */
  onLine(listener: (line: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Mark boot as finished. Lines pushed before this are boot lines. */
  endBoot(): void {
    this.booted = true;
  }

  /** Boot lines other than the two exact no-OAuth notice lines. */
  unexpectedBootLines(): string[] {
    return this.bootLines.filter((l) => !EXEMPT_BOOT_LINES.has(l));
  }

  /** Declare a pattern as expected until clearExpectations(). The g and y flags are ignored. */
  expect(pattern: RegExp): void {
    this.patterns.push(statelessPattern(pattern));
  }

  clearExpectations(): void {
    this.patterns = [];
  }

  /** Post-boot lines not matching a declared pattern, removed from the watch as they are returned. */
  takeUnexpected(): string[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  /** The last n lines seen, for error messages. */
  tail(n: number): string[] {
    return n <= 0 ? [] : this.seen.slice(-n);
  }
}
