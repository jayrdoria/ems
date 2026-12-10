import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseServerEnv, SERVER_ENV_KEYS } from "./env";
import { deployCheck } from "@/server/security/deploy-check";

const root = path.resolve(__dirname, "../..");
function keysOf(file: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of readFileSync(path.join(root, file), "utf8").split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m?.[1]) map.set(m[1], m[2] ?? "");
  }
  return map;
}

/** Keys read outside the Node app: KumoMTA policy, KumoProxy, Compose interpolation. */
const PRODUCTION_ONLY_CONSUMERS = [
  "EMS_IMAGE_PREFIX",
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
  "POSTGRES_DB",
  "REDIS_PASSWORD",
  "MTA_WEBHOOK_URL",
  "KUMO_SMARTHOST",
  "KUMO_HOSTNAME",
  "KUMO_PROXY_USER",
  "KUMO_PROXY_PASSWORD",
  "KUMO_PROXY_LISTEN",
];

describe(".env example files", () => {
  const dev = keysOf(".env.example");
  const prod = keysOf("deploy/.env.production.example");

  it.each(SERVER_ENV_KEYS)("%s is in both example files", (key) => {
    expect(dev.has(key), `.env.example lacks ${key}`).toBe(true);
    expect(prod.has(key), `deploy/.env.production.example lacks ${key}`).toBe(true);
  });

  it("lists every key KumoMTA, KumoProxy and Compose read in production", () => {
    for (const key of PRODUCTION_ONLY_CONSUMERS) expect(prod.has(key), key).toBe(true);
  });

  it("leaves every secret empty", () => {
    for (const [key, value] of [...dev, ...prod]) {
      if (/SECRET|PASSWORD$|TOKEN/.test(key)) expect(value, key).toBe("");
    }
  });

  it("the production template only fails the deploy check on the blanks the owner fills in", () => {
    const raw = Object.fromEntries(prod);
    // Random per run: no credential-looking literals in the repository (secret scanners).
    const fake = () => randomBytes(12).toString("hex");
    const pg = fake();
    const rd = fake();
    const filled: Record<string, string> = {
      ...raw,
      AUTH_SECRET: "a1b2c3d4".repeat(4),
      AUTH_GOOGLE_ID: "id.apps.googleusercontent.com",
      AUTH_GOOGLE_SECRET: fake(),
      GOOGLE_ALLOWED_DOMAINS: "company.test",
      POSTGRES_PASSWORD: pg,
      DATABASE_URL: `postgresql://ems:${pg}@postgres:5432/ems`,
      REDIS_PASSWORD: rd,
      REDIS_URL: `redis://:${rd}@redis:6379/0`,
      MTA_INJECT_PASSWORD: fake(),
      MTA_WEBHOOK_SECRET: "0f1e2d3c".repeat(4),
      KUMO_PROXY_PASSWORD: fake(),
      TOKEN_SIGNING_SECRET: "e5f6a7b8".repeat(4),
      ALERT_SMTP_URL: "smtps://alerts@smtp.mail.test:465",
      ALERT_EMAIL_TO: "ops@company.test",
      ADMIN_EMAILS: "admin@company.test",
    };
    const result = deployCheck(parseServerEnv(filled), filled, { allowPasswordLogin: false });
    expect(result.errors).toEqual([]);
  });
});
