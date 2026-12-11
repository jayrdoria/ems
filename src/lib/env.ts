import { z } from "zod";

/** `KEY=` in a .env file arrives as "", which should count as "not set". */
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const url = () => z.preprocess(emptyToUndefined, z.string().url());

const protocolUrl = (protocols: readonly string[]) =>
  url().refine(
    (value) => protocols.some((p) => value.startsWith(`${p}://`)),
    `must start with ${protocols.map((p) => `${p}://`).join(" or ")}`,
  );

const positiveInt = (fallback: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(fallback));

const optionalString = () => z.preprocess(emptyToUndefined, z.string().min(1).optional());

const booleanFlag = (fallback: boolean) =>
  z.preprocess(
    emptyToUndefined,
    z
      .enum(["true", "false"])
      .default(fallback ? "true" : "false")
      .transform((v) => v === "true"),
  );

/** Comma-separated list → trimmed, lowercased, non-empty items, each validated by `item`. */
const csvList = (item: z.ZodString) =>
  z.preprocess(
    (value) =>
      typeof value === "string"
        ? value
            .split(",")
            .map((v) => v.trim().toLowerCase())
            .filter(Boolean)
        : [],
    z.array(item),
  );

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Server-side environment. Add keys here as each phase starts using them.
 * Never import this from client components.
 */
const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: url(),
  /** May contain {domain} (replaced by the sending domain, D-12), e.g. https://track.{domain} */
  TRACKING_BASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .refine(
        (v) => z.string().url().safeParse(v.replaceAll("{domain}", "example.com")).success,
        "must be a URL",
      ),
  ),
  DATABASE_URL: protocolUrl(["postgresql", "postgres"]),
  REDIS_URL: protocolUrl(["redis", "rediss"]),

  // Auth (phase 4). Same conventions as Mailcraft and the leave system.
  AUTH_SECRET: z.preprocess(emptyToUndefined, z.string().min(32, "must be at least 32 characters")),
  AUTH_GOOGLE_ID: optionalString(),
  AUTH_GOOGLE_SECRET: optionalString(),
  GOOGLE_ALLOWED_DOMAINS: csvList(z.string().regex(DOMAIN, "must be a domain name")),
  PASSWORD_LOGIN_ENABLED: booleanFlag(false),
  ADMIN_EMAILS: csvList(z.string().email()),

  GLOBAL_DAILY_SEND_CAP: positiveInt(300_000),
  /** Raw event partitions older than this are dropped after their rollups exist (ADR-0006). */
  EVENT_RETENTION_DAYS: positiveInt(60),
  /** Message rows older than this are deleted (ADR-0006). */
  MESSAGE_RETENTION_MONTHS: positiveInt(13),

  // CSV imports (phase 5). The directory is shared by the app and worker containers.
  UPLOAD_DIR: z.preprocess(emptyToUndefined, z.string().startsWith("/").default("/data/uploads")),
  IMPORT_MAX_BYTES: positiveInt(100_000_000),

  // Tracking + unsubscribe tokens (phase 6). PREVIOUS is accepted for verification only (key rotation).
  TOKEN_SIGNING_SECRET: z.preprocess(
    emptyToUndefined,
    z.string().min(32, "must be at least 32 characters"),
  ),
  TOKEN_SIGNING_SECRET_PREVIOUS: z.preprocess(emptyToUndefined, z.string().min(32).optional()),

  // KumoMTA (phase 7, ADR-0001): HTTP injection with Basic auth, HMAC-signed log webhooks.
  MTA_INJECT_URL: protocolUrl(["http", "https"]),
  MTA_INJECT_USER: z.preprocess(emptyToUndefined, z.string().min(1)),
  MTA_INJECT_PASSWORD: z.preprocess(
    emptyToUndefined,
    z.string().min(16, "must be at least 16 characters"),
  ),
  MTA_WEBHOOK_SECRET: z.preprocess(
    emptyToUndefined,
    z.string().min(32, "must be at least 32 characters"),
  ),

  // DKIM private keys, one `<domain>.key` per sending domain; the volume KumoMTA signs from.
  DKIM_KEY_DIR: z.preprocess(
    emptyToUndefined,
    z.string().startsWith("/").default("/data/kumo-dkim"),
  ),

  // Production DNS (ADR-0008): app domain + app server IP feed `pnpm dns:*`; optional elsewhere.
  APP_DOMAIN: z.preprocess(
    emptyToUndefined,
    z.string().toLowerCase().regex(DOMAIN, "must be a domain name").optional(),
  ),
  APP_SERVER_IP: z.preprocess(emptyToUndefined, z.string().ip({ version: "v4" }).optional()),
  /** DMARC aggregate reports; defaults to dmarc@<APP_DOMAIN> (D9). */
  DMARC_RUA: z.preprocess(emptyToUndefined, z.string().email().optional()),
  /** Cloudflare API token with Zone.DNS edit on the EMS zones (D3). */
  DNS_PROVIDER_API_TOKEN: optionalString(),

  // Alerts (D6): email through an external SMTP account, never through the sending pairs.
  ALERT_SMTP_URL: z.preprocess(emptyToUndefined, protocolUrl(["smtp", "smtps"]).optional()),
  ALERT_EMAIL_FROM: z.preprocess(emptyToUndefined, z.string().email().optional()),
  /** Display name on alert emails, e.g. "EMS Alerts" (quote it in .env: it contains a space). */
  ALERT_EMAIL_FROM_NAME: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .max(64)
      .regex(/^[^\r\n"<>]+$/, "plain text, without quotes or angle brackets")
      .optional(),
  ),
  ALERT_EMAIL_TO: csvList(z.string().email()),

  // Pair health probe (ADR-0008): SOCKS5 greeting to each pair's KumoProxy every minute.
  PAIR_PROBE_ENABLED: booleanFlag(false),
  /** Where a pair's KumoProxy listens: {ip} / {number} are replaced. */
  KUMO_PROXY_ADDRESS: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^[^\s:]+:\d{2,5}$/, "must be host:port")
      .default("{ip}:5000"),
  ),

  // Generated KumoMTA config (ADR-0008, `pnpm mta:config`): where it is written, the source
  // address each proxy binds ({ip} = the pair's IP) and the DKIM key path inside KumoMTA.
  KUMO_CONFIG_DIR: z.preprocess(
    emptyToUndefined,
    z.string().startsWith("/").default("/data/kumo-config"),
  ),
  /** SOCKS5 login KumoMTA uses on every KumoProxy; the pair probe checks it too. */
  KUMO_PROXY_USER: optionalString(),
  KUMO_PROXY_PASSWORD: optionalString(),
  KUMO_PROXY_SOURCE_ADDRESS: z.preprocess(emptyToUndefined, z.string().min(1).default("{ip}")),
  KUMO_DKIM_PATH: z.preprocess(
    emptyToUndefined,
    z.string().startsWith("/").default("/var/lib/kumo-dkim"),
  ),

  // Security (phase 13): optional comma-separated IPs/CIDRs allowed to reach the dashboard.
  DASHBOARD_IP_ALLOWLIST: optionalString(),

  // Dispatch (phase 8): parallel inject jobs per worker, dispatcher tick interval.
  INJECT_CONCURRENCY: positiveInt(16),
  DISPATCH_INTERVAL_MS: positiveInt(5_000),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Every key the app validates (both .env.example files must list them all). */
export const SERVER_ENV_KEYS = Object.keys(serverEnvSchema.shape) as (keyof ServerEnv)[];

export class EnvValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "EnvValidationError";
  }
}

/** Parses an env source. Error messages name the key only, never its value. */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const result = serverEnvSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return result.data;
}

let cached: ServerEnv | undefined;

/** Lazily validated so `next build` does not need runtime secrets. */
export function env(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}
