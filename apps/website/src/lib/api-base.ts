declare global {
  interface Window {
    __MUDDOWN_API_BASE__?: unknown;
  }
}

export interface ApiBaseInputs {
  override: unknown;
  publicApiBase: string | undefined;
  location: { protocol: string; hostname: string; port: string; origin: string };
}

/** Order: a non-empty string override; then publicApiBase; then port 3300 on the page's host when the page has a port; then the page's origin. */
export function resolveApiBase({ override, publicApiBase, location }: ApiBaseInputs): string {
  if (typeof override === "string" && override !== "") return override;
  if (publicApiBase) return publicApiBase;
  return location.port ? `${location.protocol}//${location.hostname}:3300` : location.origin;
}

/** Reads the three inputs from the browser. */
export function getApiBase(): string {
  return resolveApiBase({
    override: window.__MUDDOWN_API_BASE__,
    publicApiBase: import.meta.env.PUBLIC_API_BASE,
    location: window.location,
  });
}
