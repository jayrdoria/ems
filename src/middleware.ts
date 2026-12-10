import NextAuth from "next-auth";
import { NextResponse, type NextRequest } from "next/server";
import { authConfig } from "@/auth.config";
import { isPublicPath } from "@/lib/paths";
import { clientIp } from "@/server/api/request";
import { contentSecurityPolicy, newNonce } from "@/server/security/csp";
import { dashboardIpAllowlist } from "@/server/security/ip-allowlist";

const { auth } = NextAuth(authConfig);

/**
 * Page gate: redirects to /login without a valid session cookie. Role checks and the
 * "is this user still active" check happen in server components, which read the DB.
 *
 * API routes are NOT matched: every /api/v1 handler is wrapped in apiRoute (enforced by
 * src/app/api/route-guard.test.ts), which authenticates against the DB itself. Skipping
 * middleware there also matters for correctness: Next buffers request bodies for middleware
 * and silently truncates them at 10 MB, which corrupted large CSV uploads.
 */
export default auth((req) => {
  const { pathname, search } = req.nextUrl;
  const signedIn = Boolean(req.auth?.user);
  const publicPath = isPublicPath(pathname);

  const allowlist = dashboardIpAllowlist();
  if (!publicPath && allowlist && !allowlist.allows(clientIp(req.headers))) {
    return new NextResponse("Not found", { status: 404 });
  }
  if (pathname === "/login" && signedIn) {
    return NextResponse.redirect(new URL("/dashboard", req.nextUrl));
  }
  if (publicPath || signedIn) return withCsp(req);

  const login = new URL("/login", req.nextUrl);
  login.searchParams.set("callbackUrl", `${pathname}${search}`);
  return NextResponse.redirect(login);
});

/** Per-request nonce: Next.js reads it from the request's CSP header and tags its scripts. */
function withCsp(req: NextRequest): NextResponse {
  const csp = contentSecurityPolicy(newNonce(), process.env.NODE_ENV === "development");
  const headers = new Headers(req.headers);
  headers.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

export const config = {
  // Node.js runtime (stable since Next 15.5): Auth.js's JWT library uses compression APIs
  // the Edge runtime lacks, and the app is self-hosted on Node anyway.
  runtime: "nodejs",
  matcher: ["/((?!api/|_next/static|_next/image|favicon.ico|robots.txt).*)"],
};
