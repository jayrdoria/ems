/**
 * Content-Security-Policy for pages, with a per-request nonce (set by middleware; Next.js
 * applies it to its own scripts). 'strict-dynamic' lets those scripts load chunks.
 * Styles allow inline (React style props, email preview HTML). Images allow any https/http
 * source because the template preview (a sandboxed srcdoc iframe, which inherits this
 * policy) shows the email's remote images. No frames of us anywhere (frame-ancestors).
 */
export function contentSecurityPolicy(nonce: string, dev: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "frame-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    // Chrome applies form-action to the redirect after a form post (Google sign-in).
    "form-action 'self' https://accounts.google.com",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

/** For API responses (JSON, redirects, the tracking pixel): nothing may be loaded or framed. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
