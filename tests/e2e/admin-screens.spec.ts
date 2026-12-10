import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";

/** Phase 12 admin screens render for an admin (read-only: nothing is changed). */
const { admin } = JSON.parse(
  readFileSync(path.join(__dirname, ".auth", "credentials.json"), "utf8"),
) as { admin: { email: string; password: string } };

test("admin screens load", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(admin.email);
  await page.getByLabel("Password", { exact: true }).fill(admin.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 }); // first dev compile is slow

  const screens: [string, string, RegExp | string][] = [
    ["Approvals", "Approvals", /Nothing to approve|Approve/],
    ["Pairs & warmup", "Pairs & warmup", "sender1.test"],
    ["Users", "Users", admin.email],
    ["Settings", "Settings", "Kill switch"],
    ["Audit log", "Audit log", "auth.login"],
  ];
  for (const [link, heading, content] of screens) {
    await page.getByRole("link", { name: link, exact: true }).click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page.getByText(content).first()).toBeVisible();
    await expect(page.getByText("Could not load this data")).toHaveCount(0);
  }

  // Sign out uses the Auth.js endpoint (no server action that can go stale after a deploy).
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
});
