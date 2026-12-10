import { describe, expect, it } from "vitest";
import { parseServerEnv } from "@/lib/env";
import { contentSecurityPolicy } from "./csp";
import { allowedOrigins, isCrossSiteMutation } from "./csrf";
import { deployCheck } from "./deploy-check";
import { parseIpAllowlist } from "./ip-allowlist";

const origins = allowedOrigins(["https://ems.example.com", undefined, "not a url"]);
const h = (init: Record<string, string>) => new Headers(init);

describe("CSRF check", () => {
  it("allows safe methods and same-origin mutations", () => {
    expect(isCrossSiteMutation("GET", h({ origin: "https://evil.test" }), origins)).toBe(false);
    expect(isCrossSiteMutation("POST", h({ origin: "https://ems.example.com" }), origins)).toBe(
      false,
    );
    expect(isCrossSiteMutation("POST", h({ "sec-fetch-site": "same-origin" }), origins)).toBe(
      false,
    );
  });
  it("refuses foreign or null origins and cross-site fetches", () => {
    expect(isCrossSiteMutation("POST", h({ origin: "https://evil.test" }), origins)).toBe(true);
    expect(isCrossSiteMutation("DELETE", h({ origin: "null" }), origins)).toBe(true);
    expect(isCrossSiteMutation("PUT", h({ "sec-fetch-site": "cross-site" }), origins)).toBe(true);
  });
  it("lets non-browser clients (no Origin, no Sec-Fetch-Site) through to auth", () => {
    expect(isCrossSiteMutation("POST", h({}), origins)).toBe(false);
  });
});

describe("dashboard IP allowlist", () => {
  it("is off when unset", () => {
    expect(parseIpAllowlist(undefined)).toBeNull();
    expect(parseIpAllowlist(" , ")).toBeNull();
  });
  it("matches addresses and CIDRs, IPv4 and IPv6", () => {
    const list = parseIpAllowlist("203.0.113.7, 198.51.100.0/24, 2001:db8::/32");
    expect(list?.allows("203.0.113.7")).toBe(true);
    expect(list?.allows("::ffff:198.51.100.42")).toBe(true);
    expect(list?.allows("2001:db8:1::5")).toBe(true);
    expect(list?.allows("203.0.113.8")).toBe(false);
    expect(list?.allows("unknown")).toBe(false);
  });
  it("rejects malformed entries", () => {
    expect(() => parseIpAllowlist("10.0.0.0/33")).toThrow(/invalid prefix/);
    expect(() => parseIpAllowlist("intranet")).toThrow(/invalid entry/);
  });
});

describe("page CSP", () => {
  it("uses the nonce, forbids framing, and only allows eval in dev", () => {
    const prod = contentSecurityPolicy("abc", false);
    expect(prod).toContain("'nonce-abc'");
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("object-src 'none'");
    expect(prod).not.toContain("unsafe-eval");
    expect(contentSecurityPolicy("abc", true)).toContain("'unsafe-eval'");
  });
});

describe("deploy check", () => {
  const base = {
    NODE_ENV: "production",
    APP_URL: "https://app.ems-app.test",
    AUTH_URL: "https://app.ems-app.test",
    APP_DOMAIN: "ems-app.test",
    APP_SERVER_IP: "192.0.2.39",
    KUMO_HOSTNAME: "mx.ems-app.test",
    PAIR_PROBE_ENABLED: "true",
    ALERT_SMTP_URL: "smtps://alerts:pw@smtp.mail.test:465",
    ALERT_EMAIL_TO: "ops@ems-app.test",
    POSTGRES_PASSWORD: "8f3a9c2e7b1d4f6a", // gitleaks:allow (test fixture, not a secret)
    REDIS_PASSWORD: "1c9e4b7a2f8d3e6b", // gitleaks:allow (test fixture, not a secret)
    KUMO_PROXY_PASSWORD: "5d2a8f1c9b7e3a4d", // gitleaks:allow (test fixture, not a secret)
    TRACKING_BASE_URL: "https://track.{domain}",
    DATABASE_URL: "postgresql://u:p@db:5432/ems",
    REDIS_URL: "redis://redis:6379",
    AUTH_SECRET: "a1b2c3d4".repeat(4),
    AUTH_GOOGLE_ID: "id",
    AUTH_GOOGLE_SECRET: "secret",
    GOOGLE_ALLOWED_DOMAINS: "example.com",
    ADMIN_EMAILS: "admin@example.com",
    TOKEN_SIGNING_SECRET: "e5f6a7b8".repeat(4),
    MTA_INJECT_URL: "http://kumomta:8000",
    MTA_INJECT_USER: "ems",
    MTA_INJECT_PASSWORD: "9c8b7a6d5e4f3a2b", // gitleaks:allow (test fixture, not a secret)
    MTA_WEBHOOK_SECRET: "0f1e2d3c".repeat(4),
    DASHBOARD_IP_ALLOWLIST: "203.0.113.0/24",
  };
  const run = (overrides: Record<string, string>, allowPasswordLogin = false) => {
    const raw = { ...base, ...overrides };
    return deployCheck(parseServerEnv(raw), raw, { allowPasswordLogin });
  };

  it("passes a correct production environment", () => {
    expect(run({})).toEqual({ errors: [], warnings: [] });
  });
  it("fails when password login is left on, unless deliberately allowed", () => {
    expect(run({ PASSWORD_LOGIN_ENABLED: "true" }).errors.join()).toContain(
      "PASSWORD_LOGIN_ENABLED",
    );
    const allowed = run({ PASSWORD_LOGIN_ENABLED: "true" }, true);
    expect(allowed.errors).toEqual([]);
    expect(allowed.warnings.join()).toContain("PASSWORD_LOGIN_ENABLED");
  });
  it("fails without Google SSO, on http URLs and with the local smart host", () => {
    const r = run({
      AUTH_GOOGLE_ID: "",
      APP_URL: "http://ems.example.com",
      KUMO_SMARTHOST: "x:25",
    });
    expect(r.errors.join("\n")).toMatch(/Google SSO is not configured/);
    expect(r.errors.join("\n")).toMatch(/APP_URL must use https/);
    expect(r.errors.join("\n")).toMatch(/KUMO_SMARTHOST/);
  });
  it("fails on the production topology rules (ADR-0008)", () => {
    const r = run({
      TRACKING_BASE_URL: "https://track.ems-app.test",
      AUTH_URL: "https://other.ems-app.test",
      MTA_INJECT_URL: "https://mta.public.test:8000",
      APP_SERVER_IP: "",
    });
    const all = r.errors.join("\n");
    expect(all).toMatch(/TRACKING_BASE_URL must contain \{domain\}/);
    expect(all).toMatch(/AUTH_URL must equal APP_URL/);
    expect(all).toMatch(/MTA_INJECT_URL must point at the internal kumomta container/);
    expect(all).toMatch(/APP_DOMAIN and APP_SERVER_IP must be set/);
  });
  it("fails on missing, short or placeholder secrets and never prints their values", () => {
    const r = run({
      REDIS_PASSWORD: "",
      POSTGRES_PASSWORD: "q7w8e9",
      KUMO_PROXY_PASSWORD: "changeme-changeme",
    });
    const all = r.errors.join("\n");
    expect(all).toMatch(/REDIS_PASSWORD is not set/);
    expect(all).toMatch(/POSTGRES_PASSWORD is too short/);
    expect(all).toMatch(/KUMO_PROXY_PASSWORD looks like a placeholder/);
    expect(all).not.toMatch(/changeme|q7w8e9/);
  });
  it("warns when alerts or the pair probe are off", () => {
    const r = run({ ALERT_SMTP_URL: "", PAIR_PROBE_ENABLED: "false" });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join("\n")).toMatch(/Email alerts are not configured/);
    expect(r.warnings.join("\n")).toMatch(/PAIR_PROBE_ENABLED is off/);
  });
});
