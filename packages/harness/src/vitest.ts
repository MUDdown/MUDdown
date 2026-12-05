import { afterAll, afterEach, beforeAll, expect } from "vitest";
import type { StartServerOptions } from "./launcher.js";
import { startServer } from "./test-server.js";
import type { TestServer } from "./test-server.js";

/** Call at the top of a test file. Registers beforeAll/afterEach/afterAll. */
export function useServer(options?: StartServerOptions): { readonly server: TestServer } {
  let current: TestServer | undefined;

  beforeAll(async () => {
    current = await startServer(options);
  });

  afterEach(async () => {
    if (!current) return;
    await current.closeSessions();
    expect(current.takeProblems()).toEqual([]);
  });

  afterAll(async () => {
    await current?.stop();
  });

  return {
    get server(): TestServer {
      if (!current) throw new Error("useServer(): server is not started; use it inside a test or hook");
      return current;
    },
  };
}
