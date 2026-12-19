import type { LinkTable, TerminalMessage, TextRun } from "@muddown/shared";

export function terminalFallback(lines: TextRun[][]): string {
  const text = lines.map((line) => line.map((run) => run.text).join("")).join("\n");
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

/** The records of `tables` for the keys in `keys`, or undefined when there are none. */
export function linksFor(keys: Iterable<string>, tables: Iterable<LinkTable | undefined>): LinkTable | undefined {
  let out: LinkTable | undefined;
  const wanted = new Set(keys);
  for (const table of tables) {
    if (table === undefined) continue;
    for (const key of Object.keys(table)) {
      if (wanted.has(key)) (out ??= {})[key] = table[key];
    }
  }
  return out;
}

export function buildTerminalMessage(
  lines: TextRun[][],
  options: { id: string; timestamp: string; prompt?: true; replaces?: string; links?: (LinkTable | undefined)[] },
): TerminalMessage {
  const terminal: TerminalMessage["meta"]["terminal"] = { lines };
  if (options.prompt) terminal.prompt = true;
  if (options.replaces !== undefined) terminal.replaces = options.replaces;
  const links = linksFor(
    lines.flatMap((line) => line.flatMap((run) => (run.style?.link === undefined ? [] : [run.style.link]))),
    options.links ?? [],
  );
  if (links) terminal.links = links;
  return {
    v: 1,
    id: options.id,
    type: "terminal",
    timestamp: options.timestamp,
    muddown: terminalFallback(lines),
    meta: { terminal },
  };
}
