/**
 * CSRF defence for cookie-authenticated API mutations (EMS-PLAN §13). The session cookie is
 * SameSite=Lax, which already blocks most cross-site POSTs; this adds an explicit check:
 * a browser request is refused when Sec-Fetch-Site says cross-site, or when its Origin is
 * not one of the app's own origins. Requests with neither header are not from a browser
 * (no ambient cookies to abuse) and fall through to normal authentication.
 * Server actions and Auth.js routes have their own built-in Origin/CSRF-token checks.
 */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function allowedOrigins(urls: readonly (string | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const u of urls) {
    if (!u) continue;
    try {
      out.add(new URL(u).origin);
    } catch {
      // ignore malformed entries; env validation reports them
    }
  }
  return out;
}

export function isCrossSiteMutation(
  method: string,
  headers: Headers,
  origins: ReadonlySet<string>,
): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false;
  const site = headers.get("sec-fetch-site");
  if (site === "cross-site") return true;
  const origin = headers.get("origin");
  if (origin === null) return false;
  // "null" (sandboxed iframe, file://, some redirects) is never one of ours.
  return !origins.has(origin);
}
