import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Middleware does not run for /api (see src/middleware.ts), so every /api/v1 handler must be
 * wrapped in apiRoute, which does authentication, roles, rate limits and validation.
 * This test fails the build if a handler is exported any other way.
 */
const API_V1 = path.join(__dirname, "v1");
const HANDLER =
  /export\s+(?:const|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b([^\n]*)/g;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return name === "route.ts" ? [full] : [];
  });
}

describe("API route guard", () => {
  const files = routeFiles(API_V1);

  it("finds the route files", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files.map((f) => [path.relative(API_V1, f), f]))(
    "%s wraps every handler in apiRoute",
    (_rel, file) => {
      const source = readFileSync(file, "utf8");
      const handlers = [...source.matchAll(HANDLER)];
      expect(handlers.length).toBeGreaterThan(0);
      for (const [, method, rest] of handlers) {
        expect(rest, `${method} must be "export const ${method} = apiRoute(...)"`).toMatch(
          /^\s*=\s*apiRoute\(/,
        );
      }
    },
  );
});
