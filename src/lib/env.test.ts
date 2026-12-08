import { describe, expect, it } from "vitest";
import { EnvValidationError, parseServerEnv } from "./env";

const valid = {
  NODE_ENV: "development",
  APP_URL: "http://localhost:3000",
  TRACKING_BASE_URL: "http://localhost:3000",
  DATABASE_URL: "postgresql://ems:secret@postgres:5432/ems",
  REDIS_URL: "redis://:secret@redis:6379",
  AUTH_SECRET: "x".repeat(32),
  TOKEN_SIGNING_SECRET: "t".repeat(32),
  MTA_INJECT_URL: "http://kumomta:8000",
  MTA_INJECT_USER: "ems",
  MTA_INJECT_PASSWORD: "p".repeat(16),
  MTA_WEBHOOK_SECRET: "w".repeat(32),
  GLOBAL_DAILY_SEND_CAP: "300000",
};

describe("parseServerEnv", () => {
  it("parses a valid env and coerces numbers", () => {
    const env = parseServerEnv(valid);
    expect(env.GLOBAL_DAILY_SEND_CAP).toBe(300_000);
    expect(env.DATABASE_URL).toBe(valid.DATABASE_URL);
  });

  it("applies defaults for optional keys", () => {
    const { GLOBAL_DAILY_SEND_CAP: _cap, NODE_ENV: _node, ...rest } = valid;
    const env = parseServerEnv(rest);
    expect(env.GLOBAL_DAILY_SEND_CAP).toBe(300_000);
    expect(env.NODE_ENV).toBe("development");
    expect(env.PASSWORD_LOGIN_ENABLED).toBe(false);
    expect(env.GOOGLE_ALLOWED_DOMAINS).toEqual([]);
    expect(env.ADMIN_EMAILS).toEqual([]);
    expect(env.AUTH_GOOGLE_ID).toBeUndefined();
  });

  it("fails when a required key is missing", () => {
    const { DATABASE_URL: _db, ...rest } = valid;
    expect(() => parseServerEnv(rest)).toThrow(EnvValidationError);
    expect(() => parseServerEnv(rest)).toThrow(/DATABASE_URL/);
  });

  it("treats an empty value as missing", () => {
    expect(() => parseServerEnv({ ...valid, REDIS_URL: "" })).toThrow(/REDIS_URL/);
  });

  it("rejects the wrong protocol", () => {
    expect(() => parseServerEnv({ ...valid, DATABASE_URL: "mysql://x@y/z" })).toThrow(
      /DATABASE_URL/,
    );
  });

  it("never echoes secret values in the error", () => {
    const secret = "postgresql-not-a-url-super-secret";
    try {
      parseServerEnv({ ...valid, DATABASE_URL: secret, AUTH_SECRET: "short-secret-value" });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(secret);
      expect(String(error)).not.toContain("short-secret-value");
      expect(String(error)).toMatch(/AUTH_SECRET/);
    }
  });

  it("parses comma lists: trimmed, lowercased, validated", () => {
    const env = parseServerEnv({
      ...valid,
      GOOGLE_ALLOWED_DOMAINS: " Company.com , other.org ",
      ADMIN_EMAILS: "Admin@Company.com,ops@company.com,",
    });
    expect(env.GOOGLE_ALLOWED_DOMAINS).toEqual(["company.com", "other.org"]);
    expect(env.ADMIN_EMAILS).toEqual(["admin@company.com", "ops@company.com"]);
    expect(() => parseServerEnv({ ...valid, GOOGLE_ALLOWED_DOMAINS: "not a domain" })).toThrow(
      /GOOGLE_ALLOWED_DOMAINS/,
    );
    expect(() => parseServerEnv({ ...valid, ADMIN_EMAILS: "nope" })).toThrow(/ADMIN_EMAILS/);
  });

  it("only accepts true/false for boolean flags", () => {
    expect(
      parseServerEnv({ ...valid, PASSWORD_LOGIN_ENABLED: "true" }).PASSWORD_LOGIN_ENABLED,
    ).toBe(true);
    expect(() => parseServerEnv({ ...valid, PASSWORD_LOGIN_ENABLED: "yes" })).toThrow(
      /PASSWORD_LOGIN_ENABLED/,
    );
  });
});
