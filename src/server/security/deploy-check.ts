import type { ServerEnv } from "@/lib/env";
import { authPolicy } from "@/server/auth/policy";
import { parseIpAllowlist } from "./ip-allowlist";

export interface DeployCheckResult {
  errors: string[];
  warnings: string[];
}

/**
 * Production readiness of the environment (run before every deploy: `pnpm check:deploy`).
 * Errors block the deploy; warnings are printed. Password login left on in production is an
 * error unless the break-glass use is deliberate (`allowPasswordLogin`).
 */
export function deployCheck(
  e: ServerEnv,
  raw: Record<string, string | undefined>,
  opts: { allowPasswordLogin: boolean },
): DeployCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const https = (key: string, value: string) => {
    if (!value.startsWith("https://")) errors.push(`${key} must use https:// in production`);
  };

  if (e.NODE_ENV !== "production") errors.push("NODE_ENV must be production");
  https("APP_URL", e.APP_URL);
  https("TRACKING_BASE_URL", e.TRACKING_BASE_URL);
  https("AUTH_URL", raw.AUTH_URL ?? "");
  if (raw.KUMO_SMARTHOST) {
    errors.push("KUMO_SMARTHOST must be empty in production (it relays all mail to one host)");
  }

  const policy = authPolicy(e);
  if (!policy.googleEnabled) {
    errors.push(
      "Google SSO is not configured (AUTH_GOOGLE_ID, AUTH_GOOGLE_SECRET, GOOGLE_ALLOWED_DOMAINS): password login would be forced on",
    );
  } else if (policy.passwordEnabled) {
    (opts.allowPasswordLogin ? warnings : errors).push(
      "PASSWORD_LOGIN_ENABLED=true: password login is a weaker path than Google SSO + MFA. Turn it off after break-glass use" +
        (opts.allowPasswordLogin ? "" : " (or pass --allow-password-login deliberately)"),
    );
  }
  if (e.ADMIN_EMAILS.length === 0)
    warnings.push("ADMIN_EMAILS is empty: no admin can be bootstrapped");

  try {
    if (!parseIpAllowlist(raw.DASHBOARD_IP_ALLOWLIST)) {
      warnings.push("DASHBOARD_IP_ALLOWLIST is not set: the login page is reachable from any IP");
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  return { errors, warnings };
}
