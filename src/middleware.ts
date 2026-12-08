import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig } from "@/auth.config";
import { isPublicPath } from "@/lib/paths";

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

  if (pathname === "/login" && signedIn) {
    return NextResponse.redirect(new URL("/", req.nextUrl));
  }
  if (isPublicPath(pathname) || signedIn) return NextResponse.next();

  const login = new URL("/login", req.nextUrl);
  login.searchParams.set("callbackUrl", `${pathname}${search}`);
  return NextResponse.redirect(login);
});

export const config = {
  // Node.js runtime (stable since Next 15.5): Auth.js's JWT library uses compression APIs
  // the Edge runtime lacks, and the app is self-hosted on Node anyway.
  runtime: "nodejs",
  matcher: ["/((?!api/|_next/static|_next/image|favicon.ico|robots.txt).*)"],
};
