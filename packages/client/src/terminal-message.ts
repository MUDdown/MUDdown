import type { TerminalMessage, TextRun } from "@muddown/shared";

export function terminalFallback(lines: TextRun[][]): string {
  const text = lines.map((line) => line.map((run) => run.text).join("")).join("\n");
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

export function buildTerminalMessage(
  lines: TextRun[][],
  options: { id: string; timestamp: string; prompt?: true; replaces?: string },
): TerminalMessage {
  const terminal: TerminalMessage["meta"]["terminal"] = { lines };
  if (options.prompt) terminal.prompt = true;
  if (options.replaces !== undefined) terminal.replaces = options.replaces;
  return {
    v: 1,
    id: options.id,
    type: "terminal",
    timestamp: options.timestamp,
    muddown: terminalFallback(lines),
    meta: { terminal },
  };
}
