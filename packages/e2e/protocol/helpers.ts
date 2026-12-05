import { fileURLToPath } from "node:url";
import { validateEnvelope } from "@muddown/harness";
import type { StartServerOptions } from "@muddown/harness";
import type { ServerMessage } from "@muddown/shared";
import WebSocket from "ws";
import { useServer } from "@muddown/harness/vitest";

export const FIXTURE_WORLD: string = fileURLToPath(new URL("../world", import.meta.url));

export function useFixtureServer(options?: StartServerOptions) {
  return useServer({ worldDir: FIXTURE_WORLD, ...options });
}

const RAW_TIMEOUT = 5000;

export interface RawClient {
  ws: WebSocket;
  frames: ServerMessage[];
  /** Resolves with the first frame (from the start) matching `predicate`; rejects on close or timeout. */
  next(predicate: (m: ServerMessage) => boolean): Promise<ServerMessage>;
}

export function openRaw(url: string): RawClient {
  const ws = new WebSocket(url);
  const frames: ServerMessage[] = [];
  const listeners = new Set<() => void>();
  let closed = false;
  ws.on("message", (data) => {
    frames.push(validateEnvelope(data.toString()));
    for (const l of [...listeners]) l();
  });
  ws.on("close", () => {
    closed = true;
    for (const l of [...listeners]) l();
  });
  ws.on("error", () => undefined);
  return {
    ws,
    frames,
    next(predicate) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(() => reject(new Error("timed out waiting for a frame"))), RAW_TIMEOUT);
        const finish = (fn: () => void): void => {
          clearTimeout(timer);
          listeners.delete(check);
          fn();
        };
        const check = (): void => {
          const hit = frames.find(predicate);
          if (hit) finish(() => resolve(hit));
          else if (closed) finish(() => reject(new Error("connection closed while waiting for a frame")));
        };
        listeners.add(check);
        check();
      });
    },
  };
}

export const isReady = (m: ServerMessage): boolean => m.meta?.ready === true;
export const isAck = (m: ServerMessage): boolean => m.meta?.commandDone === true;

export function frame(extra: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, type: "command", timestamp: new Date().toISOString(), ...extra });
}

