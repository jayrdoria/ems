import type { ServerEnv } from "@/lib/env";

/**
 * Login rules, shared with Mailcraft and the leave system:
 * - Google SSO is on only when client id, secret and GOOGLE_ALLOWED_DOMAINS are all set.
 * - Password login is on when PASSWORD_LOGIN_ENABLED=true, and forced on while Google SSO
 *   is not configured, so a missing Google env can never lock everyone out.
 */
export interface AuthPolicy {
  googleEnabled: boolean;
  passwordEnabled: boolean;
  allowedDomains: readonly string[];
  adminEmails: readonly string[];
}

export function authPolicy(
  e: Pick<
    ServerEnv,
    | "AUTH_GOOGLE_ID"
    | "AUTH_GOOGLE_SECRET"
    | "GOOGLE_ALLOWED_DOMAINS"
    | "PASSWORD_LOGIN_ENABLED"
    | "ADMIN_EMAILS"
  >,
): AuthPolicy {
  const googleEnabled = Boolean(
    e.AUTH_GOOGLE_ID && e.AUTH_GOOGLE_SECRET && e.GOOGLE_ALLOWED_DOMAINS.length > 0,
  );
  return {
    googleEnabled,
    passwordEnabled: e.PASSWORD_LOGIN_ENABLED || !googleEnabled,
    allowedDomains: e.GOOGLE_ALLOWED_DOMAINS,
    adminEmails: e.ADMIN_EMAILS,
  };
}

export type GoogleRejection = "GoogleDomain" | "GoogleNoAccount";

export interface GoogleClaims {
  email?: string | null;
  email_verified?: unknown;
  hd?: unknown;
}

/**
 * The `hd` URL parameter is only a UI hint; this is the real check. All three must hold:
 * verified email (strictly boolean true), Workspace `hd` claim allowed, email domain allowed.
 * A personal Google account using a work address has no `hd` and is rejected.
 */
export function checkGoogleClaims(
  claims: GoogleClaims | undefined,
  allowedDomains: readonly string[],
): "GoogleDomain" | null {
  const email = claims?.email?.trim().toLowerCase();
  const hostedDomain = typeof claims?.hd === "string" ? claims.hd.toLowerCase() : "";
  const emailDomain = email?.split("@")[1] ?? "";
  const ok =
    Boolean(email) &&
    claims?.email_verified === true &&
    allowedDomains.includes(hostedDomain) &&
    allowedDomains.includes(emailDomain);
  return ok ? null : "GoogleDomain";
}

export function isGoogleSignInEmail(policy: AuthPolicy, email: string): boolean {
  return policy.allowedDomains.includes(email.trim().toLowerCase().split("@")[1] ?? "");
}

/** An account must keep at least one working way to sign in. Returns an error message or null. */
export function accountSignInError(
  policy: AuthPolicy,
  email: string,
  hasPassword: boolean,
): string | null {
  const canUsePassword = hasPassword && policy.passwordEnabled;
  const canUseGoogle = policy.googleEnabled && isGoogleSignInEmail(policy, email);
  if (canUsePassword || canUseGoogle) return null;
  if (!policy.googleEnabled) return "A password is required while Google sign-in is not configured";
  return `Email must be a ${policy.allowedDomains.map((d) => `@${d}`).join(" / ")} Google Workspace address, or the account needs a password`;
}
