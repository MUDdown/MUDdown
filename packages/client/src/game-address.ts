export type GameAddressProblem = "empty" | "not-a-url" | "scheme" | "insecure" | "credentials";
export type GameAddress =
  | { ok: true; url: string; host: string; secure: boolean }
  | { ok: false; reason: GameAddressProblem };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function parseGameAddress(input: string): GameAddress {
  const trimmed = input.trim();
  if (trimmed === "") return { ok: false, reason: "empty" };

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `wss://${trimmed}`);
  } catch {
    return { ok: false, reason: "not-a-url" };
  }

  if (parsed.username !== "" || parsed.password !== "") return { ok: false, reason: "credentials" };

  let secure: boolean;
  if (parsed.protocol === "wss:") {
    secure = true;
  } else if (parsed.protocol === "ws:") {
    if (!LOCAL_HOSTS.has(parsed.hostname)) return { ok: false, reason: "insecure" };
    secure = false;
  } else {
    return { ok: false, reason: "scheme" };
  }

  // `new WebSocket` throws on a URL with a fragment.
  parsed.hash = "";
  return { ok: true, url: parsed.href, host: parsed.host, secure };
}
