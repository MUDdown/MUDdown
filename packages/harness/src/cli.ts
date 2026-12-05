#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { WS_CLOSE_QUIT } from "@muddown/shared";
import { HarnessError } from "./launcher.js";
import { connectSession } from "./session.js";
import { startServer } from "./test-server.js";

const USAGE = `Usage:
  muddown-harness serve [--seed <n>] [--world <dir>] [--auth]
  muddown-harness play --url <wsUrl> <command>...
`;

async function serve(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      seed: { type: "string" },
      world: { type: "string" },
      auth: { type: "boolean" },
    },
    allowPositionals: false,
  });
  let seed: number | undefined;
  if (values.seed !== undefined) {
    seed = Number(values.seed);
    if (!Number.isInteger(seed)) throw new HarnessError(`--seed must be an integer, got "${values.seed}"`);
  }
  let stopping = false;
  let onSignal: () => void = () => {};
  const signalled = new Promise<"signal">((resolve) => {
    onSignal = () => {
      stopping = true;
      resolve("signal");
    };
  });
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const server = await startServer({ seed, worldDir: values.world, auth: values.auth });
    console.log(
      JSON.stringify({
        httpUrl: server.httpUrl,
        wsUrl: server.wsUrl,
        dbPath: server.dbPath,
        pid: server.pid,
        mcpEnv: { MUDDOWN_SERVER_URL: server.wsUrl },
      }),
    );
    const first = stopping ? "signal" : await Promise.race([signalled, server.exited]);
    if (first !== "signal") {
      console.error(`Server exited unexpectedly with code ${first}`);
      for (const line of server.stderrTail()) console.error(line);
      await server.stop().catch(() => {});
      return 1;
    }
    try {
      await server.stop();
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

async function play(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: { url: { type: "string" } },
    allowPositionals: true,
  });
  if (!values.url || positionals.length === 0) throw new UsageError("play needs --url and at least one command");
  try {
    const session = await connectSession(values.url);
    try {
      const outputs: string[] = [];
      for (const [i, text] of positionals.entries()) {
        const r = await session.command(text);
        outputs.push(r.text);
        const quitLast = i === positionals.length - 1 && /^(quit|exit)$/i.test(text.trim());
        if (r.closed && !(quitLast && session.closeCode === WS_CLOSE_QUIT)) {
          console.log(outputs.join("\n\n"));
          console.error(`Connection closed (code ${session.closeCode}) before "${text}" was acknowledged`);
          return 1;
        }
      }
      console.log(outputs.join("\n\n"));
    } finally {
      await session.close();
    }
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

class UsageError extends Error {}

function isParseArgsError(err: unknown): err is Error {
  return (
    err instanceof Error && "code" in err && typeof err.code === "string" && err.code.startsWith("ERR_PARSE_ARGS")
  );
}

export async function main(argv: string[]): Promise<number> {
  const [subcommand, ...rest] = argv;
  try {
    if (subcommand === "serve") return await serve(rest);
    if (subcommand === "play") return await play(rest);
    throw new UsageError(subcommand ? `unknown subcommand "${subcommand}"` : "missing subcommand");
  } catch (err) {
    if (err instanceof UsageError || isParseArgsError(err)) {
      console.error(`${err.message}\n${USAGE}`);
      return 2;
    }
    if (err instanceof HarnessError) {
      console.error(err.message);
      return 2;
    }
    throw err;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
      process.exit(1);
    },
  );
}
