import { defineConfig } from "vitest/config";
import { resolve } from "./vitest.shared.mjs";

/** Unit tests: no database, no network. */
export default defineConfig({
  resolve,
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "workers/**/*.test.ts"],
    exclude: ["**/*.int.test.ts", "**/node_modules/**"],
    restoreMocks: true,
  },
});
