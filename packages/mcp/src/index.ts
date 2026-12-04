#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { server, bridge } from "./server.js";

// ─── Startup ─────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  await bridge.connect();

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Graceful shutdown — idempotent, invoked on signals and unhandled errors
  let shuttingDown = false;
  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    bridge.disconnect();
    await server.close();
  }
  function handleSignal(signal: string): void {
    shutdown()
      .then(() => process.exit(0))
      .catch((err) => {
        console.error(`[mcp] Shutdown failed on ${signal}:`, err);
        process.exit(1);
      });
  }
  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));

  // Request initial state — non-fatal if the server is slow.
  // Commands are sequential because the bridge has a single pendingCommand slot.
  try {
    await bridge.sendCommand("look");
    await bridge.sendCommand("help");
  } catch (err) {
    console.error("[bridge] Initial state prefetch failed (non-fatal):", err);
  }
}

main().catch((err) => {
  console.error("MCP server failed to start:", err);
  process.exit(1);
});
