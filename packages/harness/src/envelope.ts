import type { ServerMessage } from "@muddown/shared";
import { parse } from "@muddown/parser";

export class EnvelopeError extends Error {
  constructor(rule: string, raw: string) {
    super(`Invalid envelope: ${rule}. Raw: ${raw.slice(0, 200)}`);
    this.name = "EnvelopeError";
  }
}

const TYPES = ["room", "combat", "dialogue", "system", "narrative"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMessageType(value: unknown): value is ServerMessage["type"] {
  return TYPES.some((t) => t === value);
}

export function validateEnvelope(raw: string): ServerMessage {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new EnvelopeError("not valid JSON", raw);
  }
  if (!isRecord(data)) throw new EnvelopeError("not a JSON object", raw);
  if (data.v !== 1) throw new EnvelopeError("v must be 1", raw);
  const { id, type, timestamp, muddown, meta } = data;
  if (typeof id !== "string" || id === "") throw new EnvelopeError("id must be a non-empty string", raw);
  if (!isMessageType(type)) throw new EnvelopeError(`type must be one of ${TYPES.join(", ")}`, raw);
  if (typeof timestamp !== "string" || Number.isNaN(Date.parse(timestamp))) {
    throw new EnvelopeError("timestamp must be a parseable date string", raw);
  }
  if (typeof muddown !== "string") throw new EnvelopeError("muddown must be a string", raw);
  if (meta !== undefined) {
    if (!isRecord(meta)) throw new EnvelopeError("meta must be a plain object when present", raw);
    if ("commandId" in meta && (typeof meta.commandId !== "string" || meta.commandId === "")) {
      throw new EnvelopeError("meta.commandId must be a non-empty string when present", raw);
    }
    if ("commandDone" in meta && meta.commandDone !== true) {
      throw new EnvelopeError("meta.commandDone must be true when present", raw);
    }
    if ("ready" in meta && meta.ready !== true) throw new EnvelopeError("meta.ready must be true when present", raw);
  }

  if (muddown !== "") {
    let blockCount: number;
    try {
      blockCount = parse(muddown).blocks.length;
    } catch (err) {
      throw new EnvelopeError(`muddown failed to parse (${err instanceof Error ? err.message : String(err)})`, raw);
    }
    if (type !== "narrative" && blockCount === 0) {
      throw new EnvelopeError(`${type} muddown must contain at least one container block`, raw);
    }
  }

  return meta === undefined
    ? { v: 1, id, type, timestamp, muddown }
    : { v: 1, id, type, timestamp, muddown, meta };
}
