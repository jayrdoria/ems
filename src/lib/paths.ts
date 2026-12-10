/**
 * Pages reachable without a session (middleware). API routes are not covered here: they are
 * excluded from middleware and authenticate in apiRoute, or by signed token/signature for
 * the public tracking, unsubscribe and webhook endpoints.
 */
const PUBLIC_PREFIXES = ["/u/"] as const;
const PUBLIC_EXACT = new Set(["/login", "/robots.txt", "/favicon.ico"]);

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_EXACT.has(pathname) || PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}

/** Only same-site relative paths ("/x", not "//x" or "http://…") are allowed as post-login targets. */
export function safeCallbackPath(value: unknown, fallback = "/dashboard"): string {
  if (typeof value !== "string") return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (value.startsWith("/login") || value.startsWith("/api/")) return fallback;
  return value;
}
