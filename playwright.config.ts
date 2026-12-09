import { defineConfig, devices } from "@playwright/test";

/**
 * Browser happy path against the running dev stack. Runs in the `e2e` Compose service
 * (Playwright image, sharing the app container's network so http://localhost:3000 matches
 * AUTH_URL). Run from the host: `sh scripts/e2e-ui.sh`.
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 240_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  outputDir: "test-results",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
