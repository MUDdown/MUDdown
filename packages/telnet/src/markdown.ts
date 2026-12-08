import { MARK_NAMES } from "@muddown/shared";
import type { MessageMark, TableHints } from "@muddown/shared";
import { MAX_MARKDOWN_OSC_DATA } from "./constants.js";

export type MarkdownSequence =
  | { kind: "on"; name?: string; mark?: MessageMark; table?: TableHints }
  | { kind: "off" }
  | { kind: "change"; name: string; mark?: MessageMark | "none"; check?: number; uncheck?: number };

const WORD = /^[A-Za-z0-9_-]+$/;
const ID = /^[A-Za-z0-9_-]{1,32}$/;
const HEX_COLOUR = /^[0-9A-Fa-f]{6}$/;
const TASK_NUMBER = /^[0-9]+$/;

function isMark(value: string): boolean {
  return HEX_COLOUR.test(value) || (MARK_NAMES as readonly string[]).includes(value);
}

function taskNumber(value: string | undefined): number | undefined {
  if (value === undefined || !TASK_NUMBER.test(value)) return undefined;
  const n = Number(value);
  return n >= 1 && n <= 9999 ? n : undefined;
}

/** Collect the parameters, dropping any that breaks the rules for its name; the last one that survives counts. */
function readParams(field: string): Map<string, string> {
  const params = new Map<string, string>();
  for (const pair of field.split(":")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!WORD.test(name) || !WORD.test(value)) continue;
    if (name === "id" && !ID.test(value)) continue;
    if (name === "mark" && value !== "none" && !isMark(value)) continue;
    if (name === "grid" && !["none", "rows", "cols", "all"].includes(value)) continue;
    if (name === "stripes" && value !== "none" && value !== "rows") continue;
    if (name === "rowheaders" && value !== "1") continue;
    if ((name === "check" || name === "uncheck") && taskNumber(value) === undefined) continue;
    params.set(name, value);
  }
  return params;
}

/** Read the data of an OSC 67 sequence (the text after `67;`). Null when the sequence is to be ignored. */
export function parseMarkdownSequence(data: string): MarkdownSequence | null {
  if (data.length > MAX_MARKDOWN_OSC_DATA) return null;
  const first = data.split(";", 1)[0];
  if (first === "0") return { kind: "off" };
  if (first !== "1" && first !== "2") return null;
  const params = readParams(data.split(";")[1] ?? "");
  const name = params.get("id");
  const mark = params.get("mark");

  if (first === "1") {
    const result: MarkdownSequence = { kind: "on" };
    if (name !== undefined) result.name = name;
    if (mark !== undefined && mark !== "none") result.mark = mark;
    const table: TableHints = {};
    const grid = params.get("grid");
    if (grid === "none" || grid === "rows" || grid === "cols" || grid === "all") table.grid = grid;
    const stripes = params.get("stripes");
    if (stripes === "none" || stripes === "rows") table.stripes = stripes;
    if (params.get("rowheaders") === "1") table.rowHeaders = true;
    if (Object.keys(table).length > 0) result.table = table;
    return result;
  }

  if (name === undefined) return null;
  const result: MarkdownSequence = { kind: "change", name };
  if (mark !== undefined) result.mark = mark;
  const check = taskNumber(params.get("check"));
  const uncheck = taskNumber(params.get("uncheck"));
  if (check === undefined || check !== uncheck) {
    if (check !== undefined) result.check = check;
    if (uncheck !== undefined) result.uncheck = uncheck;
  }
  return result;
}
