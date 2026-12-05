import { fileURLToPath } from "node:url";
import type { StartServerOptions } from "@muddown/harness";
import { useServer } from "@muddown/harness/vitest";

export const FIXTURE_WORLD: string = fileURLToPath(new URL("../world", import.meta.url));

export function useFixtureServer(options?: StartServerOptions) {
  return useServer({ worldDir: FIXTURE_WORLD, ...options });
}
