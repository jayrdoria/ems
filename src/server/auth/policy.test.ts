import { describe, expect, it } from "vitest";
import { accountSignInError, authPolicy, checkGoogleClaims } from "./policy";

const base = {
  AUTH_GOOGLE_ID: "id",
  AUTH_GOOGLE_SECRET: "secret",
  GOOGLE_ALLOWED_DOMAINS: ["company.test"],
  PASSWORD_LOGIN_ENABLED: false,
  ADMIN_EMAILS: [],
};

describe("authPolicy", () => {
  it("enables Google only when id, secret and domains are all set", () => {
    expect(authPolicy(base).googleEnabled).toBe(true);
    expect(authPolicy({ ...base, AUTH_GOOGLE_ID: undefined }).googleEnabled).toBe(false);
    expect(authPolicy({ ...base, AUTH_GOOGLE_SECRET: undefined }).googleEnabled).toBe(false);
    expect(authPolicy({ ...base, GOOGLE_ALLOWED_DOMAINS: [] }).googleEnabled).toBe(false);
  });

  it("forces password login on while Google is not configured (anti-lockout)", () => {
    expect(authPolicy(base).passwordEnabled).toBe(false);
    expect(authPolicy({ ...base, PASSWORD_LOGIN_ENABLED: true }).passwordEnabled).toBe(true);
    expect(authPolicy({ ...base, AUTH_GOOGLE_ID: undefined }).passwordEnabled).toBe(true);
  });
});

describe("checkGoogleClaims", () => {
  const ok = { email: "Jane.Doe@Company.test", email_verified: true, hd: "company.test" };
  const domains = ["company.test"];

  it("accepts a verified Workspace account on an allowed domain", () => {
    expect(checkGoogleClaims(ok, domains)).toBeNull();
  });

  it.each([
    ["unverified email", { ...ok, email_verified: false }],
    ["email_verified as a string is not trusted", { ...ok, email_verified: "true" }],
    [
      "no hd (personal Google account with a work address)",
      { email: ok.email, email_verified: true },
    ],
    ["hd from another domain", { ...ok, hd: "other.test" }],
    ["email domain differs from hd", { ...ok, email: "jane@other.test" }],
    ["gmail.com account", { email: "jane@gmail.com", email_verified: true }],
    ["missing email", { email_verified: true, hd: "company.test" }],
    ["no profile", undefined],
  ])("rejects: %s", (_label, claims) => {
    expect(checkGoogleClaims(claims, domains)).toBe("GoogleDomain");
  });
});

describe("accountSignInError", () => {
  it("accepts a Workspace address without a password when Google is on", () => {
    expect(accountSignInError(authPolicy(base), "a@company.test", false)).toBeNull();
  });

  it("requires a password for a non-Workspace address", () => {
    expect(accountSignInError(authPolicy(base), "a@other.test", false)).toMatch(/password/);
    const withPassword = authPolicy({ ...base, PASSWORD_LOGIN_ENABLED: true });
    expect(accountSignInError(withPassword, "a@other.test", true)).toBeNull();
  });

  it("requires a password while Google is not configured", () => {
    const noGoogle = authPolicy({ ...base, AUTH_GOOGLE_ID: undefined });
    expect(accountSignInError(noGoogle, "a@company.test", false)).toMatch(/password is required/);
    expect(accountSignInError(noGoogle, "a@company.test", true)).toBeNull();
  });
});
