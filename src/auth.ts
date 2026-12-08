import "server-only";
import NextAuth, { CredentialsSignin, type NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { z } from "zod";
import { authConfig } from "@/auth.config";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { isRateLimited, RATE_LIMITS, rateLimit } from "@/lib/rate-limit";
import { redis } from "@/lib/redis";
import { clientIp } from "@/server/api/request";
import { audit } from "@/server/audit";
import { verifyPassword } from "@/server/auth/password";
import { authPolicy, checkGoogleClaims, type GoogleClaims } from "@/server/auth/policy";

class RateLimitedSignin extends CredentialsSignin {
  override code = "rate_limited";
}

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(1).max(128),
});

const activeUserByEmail = (email: string) =>
  prisma.user.findFirst({
    where: { email: email.trim().toLowerCase(), isActive: true },
    select: { id: true, email: true, name: true, role: true, passwordHash: true },
  });

/** Lazy config: env is read per request, so `next build` needs no secrets. */
function buildConfig(): NextAuthConfig {
  const config = env();
  const policy = authPolicy(config);
  const providers: NextAuthConfig["providers"] = [];

  if (policy.passwordEnabled) {
    providers.push(
      Credentials({
        credentials: { email: { type: "email" }, password: { type: "password" } },
        async authorize(raw, request) {
          // Second line of defence: the login page also hides the form when this is off.
          if (!authPolicy(env()).passwordEnabled) return null;
          const parsed = credentialsSchema.safeParse(raw);
          if (!parsed.success) return null;
          const { email, password } = parsed.data;
          const ip = clientIp(request.headers);

          // Only failed attempts count towards the limits, so normal sign-ins never lock anyone out.
          const [ipBlocked, emailBlocked] = await Promise.all([
            isRateLimited(redis(), RATE_LIMITS.loginIp, ip),
            isRateLimited(redis(), RATE_LIMITS.loginEmail, email),
          ]);
          if (ipBlocked || emailBlocked) {
            await audit(prisma, {
              action: "auth.login_rate_limited",
              entityType: "user",
              metadata: { email },
              ip,
            });
            throw new RateLimitedSignin();
          }

          const user = await activeUserByEmail(email);
          const ok = await verifyPassword(user?.passwordHash, password);
          if (!user || !ok) {
            await Promise.all([
              rateLimit(redis(), RATE_LIMITS.loginIp, ip),
              rateLimit(redis(), RATE_LIMITS.loginEmail, email),
            ]);
            await audit(prisma, {
              action: "auth.login_failed",
              entityType: "user",
              entityId: user?.id,
              metadata: { email, provider: "credentials" },
              ip,
            });
            return null;
          }
          return { id: user.id, email: user.email, name: user.name, role: user.role };
        },
      }),
    );
  }

  if (policy.googleEnabled) {
    const singleDomain = policy.allowedDomains.length === 1 ? policy.allowedDomains[0] : undefined;
    providers.push(
      Google({
        clientId: config.AUTH_GOOGLE_ID,
        clientSecret: config.AUTH_GOOGLE_SECRET,
        checks: ["pkce", "state"],
        authorization: {
          params: { prompt: "select_account", ...(singleDomain ? { hd: singleDomain } : {}) },
        },
      }),
    );
  }

  return {
    ...authConfig,
    secret: config.AUTH_SECRET,
    providers,
    callbacks: {
      ...authConfig.callbacks,
      async signIn({ account, profile }) {
        if (account?.provider !== "google") return true;
        const claims = profile as GoogleClaims | undefined;
        const email = claims?.email?.toLowerCase() ?? null;

        if (checkGoogleClaims(claims, policy.allowedDomains)) {
          logger.warn("google sign-in rejected (domain)", { email });
          await audit(prisma, {
            action: "auth.login_failed",
            entityType: "user",
            metadata: { email, provider: "google", reason: "GoogleDomain" },
          });
          return "/login?error=GoogleDomain";
        }
        if (!email) return "/login?error=GoogleDomain";

        let user = await activeUserByEmail(email);
        // Bootstrap: the first sign-in of an ADMIN_EMAILS address creates the admin.
        if (!user && policy.adminEmails.includes(email)) {
          const existing = await prisma.user.findUnique({ where: { email } });
          if (!existing) {
            await prisma.user.create({ data: { email, role: "ADMIN" } });
            user = await activeUserByEmail(email);
          }
        }
        if (!user) {
          logger.warn("google sign-in rejected (no active account)", { email });
          await audit(prisma, {
            action: "auth.login_failed",
            entityType: "user",
            metadata: { email, provider: "google", reason: "GoogleNoAccount" },
          });
          return "/login?error=GoogleNoAccount";
        }
        return true;
      },
      async jwt({ token, user, account }) {
        // Google: identity from Google, id + role from our DB (token.uid must be our user id).
        if (account?.provider === "google") {
          const dbUser = token.email ? await activeUserByEmail(token.email) : null;
          if (!dbUser) throw new Error("Google sign-in: account not found");
          token.uid = dbUser.id;
          token.role = dbUser.role;
          return token;
        }
        return authConfig.callbacks.jwt({ token, user });
      },
    },
    events: {
      async signIn({ user, account }) {
        const email = user.email?.toLowerCase();
        const dbUser = email
          ? await prisma.user.findUnique({ where: { email }, select: { id: true } })
          : null;
        if (!dbUser) return;
        await prisma.user.update({ where: { id: dbUser.id }, data: { lastLoginAt: new Date() } });
        await audit(prisma, {
          actorId: dbUser.id,
          action: "auth.login",
          entityType: "user",
          entityId: dbUser.id,
          metadata: { provider: account?.provider ?? "unknown" },
        });
      },
    },
  };
}

export const { handlers, auth, signIn, signOut } = NextAuth(() => buildConfig());
