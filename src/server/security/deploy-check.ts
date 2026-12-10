import type { PrismaClient } from "@prisma/client";
import type { ServerEnv } from "@/lib/env";
import { buildKumoConfig, diffKumoConfig, loadKumoPairs } from "@/server/mta/kumo-config";
import { authPolicy } from "@/server/auth/policy";
import { parseIpAllowlist } from "./ip-allowlist";

/** Secrets that must be set, long and random in production: [key, minimum length]. */
const SECRETS: readonly [string, number][] = [
  ["AUTH_SECRET", 32],
  ["TOKEN_SIGNING_SECRET", 32],
  ["MTA_WEBHOOK_SECRET", 32],
  ["MTA_INJECT_PASSWORD", 16],
  ["POSTGRES_PASSWORD", 16],
  ["REDIS_PASSWORD", 16],
  ["KUMO_PROXY_PASSWORD", 16],
];
const PLACEHOLDER = /change.?me|password|secret|example|xxxx|todo|^(.)\1+$/i;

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

  // Production topology (ADR-0008).
  if (!e.TRACKING_BASE_URL.includes("{domain}")) {
    errors.push("TRACKING_BASE_URL must contain {domain} (e.g. https://track.{domain}, D-12)");
  }
  if (raw.AUTH_URL && raw.AUTH_URL.replace(/\/+$/, "") !== e.APP_URL.replace(/\/+$/, "")) {
    errors.push("AUTH_URL must equal APP_URL (the dashboard address)");
  }
  if (!e.APP_DOMAIN || !e.APP_SERVER_IP) errors.push("APP_DOMAIN and APP_SERVER_IP must be set");
  else if (!new URL(e.APP_URL).hostname.endsWith(`.${e.APP_DOMAIN}`)) {
    warnings.push("APP_URL is not on APP_DOMAIN");
  }
  const injectHost = new URL(e.MTA_INJECT_URL).hostname;
  if (injectHost.includes(".") || injectHost === "localhost") {
    errors.push(
      "MTA_INJECT_URL must point at the internal kumomta container (http://kumomta:8000), never a public host",
    );
  }
  if (!raw.KUMO_HOSTNAME) warnings.push("KUMO_HOSTNAME is not set (use mx.<APP_DOMAIN>)");
  if (!e.PAIR_PROBE_ENABLED) {
    warnings.push(
      "PAIR_PROBE_ENABLED is off: an unreachable sending server would not pause its pair",
    );
  }
  if (!e.ALERT_SMTP_URL || e.ALERT_EMAIL_TO.length === 0) {
    warnings.push(
      "Email alerts are not configured (ALERT_SMTP_URL, ALERT_EMAIL_TO): pauses and failures are only logged",
    );
  }
  for (const [key, min] of SECRETS) {
    const value = raw[key] ?? "";
    if (!value) errors.push(`${key} is not set`);
    else if (value.length < min) errors.push(`${key} is too short (at least ${min} characters)`);
    else if (PLACEHOLDER.test(value)) errors.push(`${key} looks like a placeholder`);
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

/**
 * `check:deploy --db`: the database and the generated files agree (run on the server, after
 * migrations). Every ACTIVE pair needs an ACTIVE (DNS-verified) domain and a DKIM key file, and
 * the KumoMTA config on disk must match what `pnpm mta:config` would write now.
 */
export async function deployCheckDb(db: PrismaClient, e: ServerEnv): Promise<DeployCheckResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pairs = await loadKumoPairs(db, e.DKIM_KEY_DIR);
  const active = await db.sendingPair.findMany({
    where: { status: "ACTIVE" },
    include: { domain: true },
  });
  if (pairs.length === 0) warnings.push("No sending pairs are registered yet");
  for (const p of active) {
    if (p.domain.status !== "ACTIVE") {
      errors.push(`pair ${p.number} is ACTIVE but ${p.domain.name} is not DNS-verified`);
    }
    if (!pairs.find((x) => x.number === p.number)?.hasDkimKey) {
      errors.push(`pair ${p.number} is ACTIVE but ${p.domain.name} has no DKIM key file`);
    }
  }
  const files = buildKumoConfig(pairs, {
    proxyAddress: e.KUMO_PROXY_ADDRESS,
    proxySourceAddress: e.KUMO_PROXY_SOURCE_ADDRESS,
    kumoDkimPath: e.KUMO_DKIM_PATH,
  });
  for (const d of await diffKumoConfig(e.KUMO_CONFIG_DIR, files)) {
    if (d.status !== "unchanged") {
      errors.push(
        `KumoMTA config ${d.name} is ${d.status === "new" ? "missing" : "out of date"}: run pnpm mta:config --apply`,
      );
    }
  }
  return { errors, warnings };
}
