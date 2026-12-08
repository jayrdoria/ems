import { defineConfig } from "vitest/config";
import { resolve } from "./vitest.shared.mjs";

/** Integration tests: real Postgres/Redis from docker compose, test database only. */
export default defineConfig({
  resolve,
  test: {
    environment: "node",
    include: ["src/**/*.int.test.ts", "workers/**/*.int.test.ts", "tests/**/*.int.test.ts"],
    exclude: ["**/node_modules/**"],
    globalSetup: ["tests/setup/int-global-setup.ts"],
    setupFiles: ["tests/setup/int-env.ts"],
    fileParallelism: false,
    restoreMocks: true,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
