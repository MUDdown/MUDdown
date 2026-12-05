import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HarnessError, startStaticSite } from "@muddown/harness";

const WEBSITE_DIST = fileURLToPath(new URL("../../../apps/website/dist", import.meta.url));

const REBUILD = "Run: npx turbo run build --filter=@muddown/website";

function hasApiBaseOverride(): boolean {
  const astroDir = `${WEBSITE_DIST}/_astro`;
  if (!existsSync(astroDir)) return false;
  return readdirSync(astroDir)
    .filter((name) => name.endsWith(".js"))
    .some((name) => readFileSync(`${astroDir}/${name}`, "utf8").includes("__MUDDOWN_API_BASE__"));
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  if (!existsSync(`${WEBSITE_DIST}/play/index.html`)) {
    throw new HarnessError(`Website build not found at ${WEBSITE_DIST}/play/index.html. ${REBUILD}`);
  }
  if (!hasApiBaseOverride()) {
    throw new HarnessError(`Website build at ${WEBSITE_DIST} predates the __MUDDOWN_API_BASE__ override. ${REBUILD}`);
  }
  const site = await startStaticSite(WEBSITE_DIST);
  process.env.E2E_SITE_ORIGIN = site.origin;
  return () => site.stop();
}
