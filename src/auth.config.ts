import type { NextAuthConfig } from "next-auth";

/** 8 hours: one working day. Authorization re-reads the user from the DB on every request anyway. */
export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

/**
 * Edge-safe part of the Auth.js config (used by middleware): no database, no argon2.
 * Providers are added in src/auth.ts.
 */
export const authConfig = {
  trustHost: true,
  // Secure (and __Secure- prefixed) cookies whenever served over https, always in production.
  // Shared with middleware so both read the same cookie name.
  useSecureCookies:
    process.env.NODE_ENV === "production" || Boolean(process.env.AUTH_URL?.startsWith("https://")),
  pages: { signIn: "/login", error: "/login" },
  session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS, updateAge: 60 * 60 },
  providers: [],
  callbacks: {
    jwt({ token, user }) {
      if (user?.id) {
        token.uid = user.id;
        token.role = user.role;
      }
      return token;
    },
    session({ session, token }) {
      // Runtime guards: the token is untrusted-shaped JSON once decoded.
      if (typeof token.uid === "string") session.user.id = token.uid;
      if (token.role === "ADMIN" || token.role === "OPERATOR") session.user.role = token.role;
      return session;
    },
  },
} satisfies NextAuthConfig;
