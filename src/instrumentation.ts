/** Runs once when the Next.js server starts: fail fast on a bad environment. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { env } = await import("@/lib/env");
    const { authPolicy } = await import("@/server/auth/policy");
    const { dashboardIpAllowlist } = await import("@/server/security/ip-allowlist");
    const { logger } = await import("@/lib/logger");
    const config = env();
    dashboardIpAllowlist(); // throws on a malformed DASHBOARD_IP_ALLOWLIST
    const policy = authPolicy(config);
    if (config.NODE_ENV === "production" && policy.passwordEnabled) {
      // Loud on purpose (EMS-PLAN phase 4 risk): a weaker login path left on in production.
      const reason = policy.googleEnabled
        ? "PASSWORD_LOGIN_ENABLED=true"
        : "Google SSO is not configured, so password login is forced on";
      for (let i = 0; i < 3; i++) {
        logger.warn("SECURITY: password login is enabled in production", { reason });
      }
    }
  }
}
