import { fileURLToPath } from "node:url";

export const FIXTURE_WORLD: string = fileURLToPath(new URL("./world", import.meta.url));
