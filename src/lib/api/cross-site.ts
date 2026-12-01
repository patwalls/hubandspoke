/**
 * No imports: middleware.ts uses this too, and it should stay out of the zod/next bundle.
 */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * True when a browser sent this state-changing request from another site.
 * Only matters for cookie-authed callers: the session cookie rides along on
 * a cross-site fetch/form, an API key never does. Reads `Sec-Fetch-Site`
 * first (every current browser sends it); falls back to comparing `Origin`
 * with the request's own host. A request with neither header is not from a
 * browser page, so there is no ambient cookie to abuse — it passes.
 */
export function isCrossSiteWrite(request: Request): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = request.headers.get("origin");
  if (!origin) return false;
  if (origin === "null") return true;
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}
