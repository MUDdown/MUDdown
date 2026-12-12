import { LINK_FEATURES } from "@muddown/client";
import type { GameAddressProblem, LinkFeature } from "@muddown/client";

export const MAX_SCROLLBACK_LINES = 5000;
/** The elements that count as lines of scrollback: terminal lines and Markdown lines. */
export const SCROLLBACK_LINE = ".term-line, .md-line";

/** The link features the page reports: every one but `gmcp:` links, which wait for GMCP. */
export const CONNECT_LINK_FEATURES: readonly LinkFeature[] = LINK_FEATURES.filter((name) => name !== "OSC_HYPERLINKS_GMCP");

const GAME_HASH = /^#game=([a-z0-9-]{1,40})$/;

export function gameIdFromHash(hash: string): string | undefined {
  return GAME_HASH.exec(hash)?.[1];
}

export function terminalSize(
  widthPx: number,
  heightPx: number,
  charWidthPx: number,
  lineHeightPx: number,
): { cols: number; rows: number } {
  if (![widthPx, heightPx, charWidthPx, lineHeightPx].every(Number.isFinite) || charWidthPx <= 0 || lineHeightPx <= 0) {
    return { cols: 80, rows: 24 };
  }
  return {
    cols: Math.max(20, Math.floor(widthPx / charWidthPx)),
    rows: Math.max(10, Math.floor(heightPx / lineHeightPx)),
  };
}

const ADDRESS_PROBLEMS: Record<GameAddressProblem, string> = {
  empty: "Enter a game address.",
  "not-a-url": "That is not a valid address.",
  scheme: "Use a wss:// address.",
  insecure: "Only wss:// addresses can be used.",
  credentials: "The address must not contain a username or password.",
};

export function addressProblemText(reason: GameAddressProblem): string {
  return ADDRESS_PROBLEMS[reason];
}

export function closeNotice(host: string, info: { code: number; reason: string; opened: boolean }): string {
  if (!info.opened) return `Could not connect to ${host}.`;
  const base = `Disconnected from ${host}.`;
  return info.reason === "" ? base : `${base} The game said: "${info.reason.slice(0, 120)}"`;
}
