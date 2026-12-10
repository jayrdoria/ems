import { describe, expect, it } from "vitest";
import { isPublicPath, safeCallbackPath } from "./paths";

describe("isPublicPath", () => {
  it.each(["/login", "/u/token", "/robots.txt"])("public: %s", (p) =>
    expect(isPublicPath(p)).toBe(true),
  );

  it.each(["/", "/campaigns", "/campaigns/new", "/login-other", "/api/authx", "/uploads"])(
    "protected: %s",
    (p) => expect(isPublicPath(p)).toBe(false),
  );
});

describe("safeCallbackPath", () => {
  it("keeps same-site relative paths", () => {
    expect(safeCallbackPath("/campaigns?x=1")).toBe("/campaigns?x=1");
  });

  it.each([
    "https://evil.test/",
    "//evil.test/",
    "/\\evil.test",
    "javascript:alert(1)",
    "/login?callbackUrl=/x",
    "/api/v1/users",
    "",
    undefined,
    42,
  ])("falls back for %s", (value) => {
    expect(safeCallbackPath(value)).toBe("/dashboard");
  });
});
