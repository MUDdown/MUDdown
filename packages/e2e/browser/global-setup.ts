import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HarnessError, startStaticSite } from "@muddown/harness";

const WEBSITE_DIST = fileURLToPath(new URL("../../../apps/website/dist", import.meta.url));

export default async function globalSetup(): Promise<() => Promise<void>> {
  if (!existsSync(`${WEBSITE_DIST}/play/index.html`)) {
    throw new HarnessError(
      `Website build not found at ${WEBSITE_DIST}/play/index.html. Run: npx turbo run build --filter=@muddown/website`,
    );
  }
  const site = await startStaticSite(WEBSITE_DIST);
  process.env.E2E_SITE_ORIGIN = site.origin;
  return () => site.stop();
}
