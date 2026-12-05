import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchServer } from "../../dist/index.js";

const dir = mkdtempSync(join(tmpdir(), "muddown-orphan-"));
const server = await launchServer(dir);
console.log(`PID ${server.pid} DIR ${dir}`);
process.exit(0);
