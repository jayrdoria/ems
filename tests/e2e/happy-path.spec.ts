import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Phases 11 + 12 "done when", in the browser only: an operator imports a CSV, creates and
 * test-sends a template, then sends a campaign and sees its numbers on the dashboard. Needs the dev stack + `pnpm e2e:setup` (see scripts/e2e-ui.sh).
 */
interface Credentials {
  email: string;
  password: string;
  inbox: string;
}

const credentials = JSON.parse(
  readFileSync(path.join(__dirname, ".auth", "credentials.json"), "utf8"),
) as Credentials;
const MAILPIT = process.env.MAILPIT_URL ?? "http://mailpit:8025";
const runId = Date.now().toString(36);

test("operator: import → template → test send → campaign → dashboard numbers", async ({ page }) => {
  await test.step("sign in with password", async () => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(credentials.email);
    await page.getByLabel("Password", { exact: true }).fill(credentials.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 }); // first dev compile is slow
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await page.getByRole("link", { name: "Lists & contacts" }).click();
    await expect(page.getByRole("heading", { name: "Lists & contacts" })).toBeVisible();
  });

  const listName = `E2E ${runId}`;
  await test.step("create a list", async () => {
    await page.getByRole("button", { name: "New list" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill(listName);
    await dialog.getByRole("button", { name: "Create list" }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("link", { name: listName }).click();
    await expect(page.getByRole("heading", { name: listName })).toBeVisible();
  });

  await test.step("import a CSV through the wizard", async () => {
    await page.getByRole("link", { name: "Import CSV" }).click();
    await expect(page).toHaveURL(/\/imports\/new\?listId=/);
    const csv = [
      "Email,First Name,Last Name",
      `ada.${runId}@example.com,Ada,Lovelace`,
      `alan.${runId}@example.com,Alan,Turing`,
      `grace.${runId}@example.com,Grace,Hopper`,
      `ADA.${runId}@example.com,Ada,Duplicate`,
      "not-an-email,Bad,Row",
    ].join("\n");
    await page.getByLabel("CSV file").setInputFiles({
      name: `contacts-${runId}.csv`,
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });

    // Mapping step: email and names are suggested from the header.
    await expect(page.getByText("First rows of the file")).toBeVisible();
    await expect(page.getByLabel(/^Email/)).toHaveText("Email");
    await page.getByRole("button", { name: "Start import" }).click();

    await expect(page).toHaveURL(/\/imports\/[0-9a-f-]{36}$/);
    await expect(page.getByText("Import complete")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("count-imported")).toContainText("3");
    await expect(page.getByTestId("count-duplicates")).toContainText("1");
    await expect(page.getByTestId("count-invalid")).toContainText("1");

    await page.getByRole("link", { name: "View list" }).click();
    await expect(page.getByText(`ada.${runId}@example.com`)).toBeVisible();
  });

  const subject = `E2E happy path ${runId}`;
  await test.step("create a template", async () => {
    await page.getByRole("link", { name: "Templates" }).first().click();
    await page.getByRole("link", { name: "New template" }).first().click();
    await page.getByLabel("Name").fill(`E2E template ${runId}`);
    await page.getByLabel("Brand").click();
    await page.getByRole("option").first().click();
    await page
      .getByLabel("HTML")
      .fill(
        `<html><body><h1>Hello {{first_name|there}}</h1>` +
          `<p><a href="https://example.com/offer">See the offer</a></p>` +
          `<p><a href="{{unsubscribe_url}}">Unsubscribe</a></p></body></html>`,
      );
    await expect(page.getByTitle("Desktop preview")).toBeVisible();
    await expect(page.getByText(/1 tracked link/)).toBeVisible();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/templates\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name: `E2E template ${runId}` })).toBeVisible();
  });

  await test.step("send a test email", async () => {
    await page.getByRole("button", { name: "Send test" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Subject").fill(subject);
    await dialog.getByLabel(credentials.inbox).check();
    await dialog.getByRole("button", { name: "Send to 1" }).click();
    await expect(page.getByText(/Sent 1 test email/)).toBeVisible();
  });

  await test.step("the test email arrives (via KumoMTA → mock receiver → Mailpit)", async () => {
    await expect
      .poll(
        async () => {
          const res = await fetch(
            `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`,
          );
          const body = (await res.json()) as { messages?: { Subject: string }[] };
          return body.messages?.map((m) => m.Subject) ?? [];
        },
        { timeout: 60_000, intervals: [1_000] },
      )
      .toContain(`[TEST] ${subject}`);
  });

  await test.step("create, review and send a campaign", async () => {
    await page.getByRole("link", { name: "Campaigns" }).first().click();
    await page.getByRole("link", { name: "New campaign" }).first().click();
    await page.getByLabel("Campaign name").fill(`E2E campaign ${runId}`);
    await page.getByLabel("Brand", { exact: true }).click();
    await page.getByRole("option").first().click();
    await page.getByLabel("Template", { exact: true }).click();
    await page.getByRole("option", { name: `E2E template ${runId}` }).click();
    await page.getByLabel("List", { exact: true }).click();
    await page.getByRole("option", { name: new RegExp(`^${listName}`) }).click();
    await page.getByLabel("Subject").fill(`Hello from ${runId}`);
    await page.getByRole("button", { name: "Save and review" }).click();

    await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("check-recipients")).toContainText("3 people");
    await page.getByRole("button", { name: "Schedule sending" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Schedule" }).click();

    // Dispatcher → KumoMTA → mock receiver → delivery webhook → events.
    await expect(page.getByText("Completed", { exact: true })).toBeVisible({ timeout: 90_000 });
    // Delivery reports arrive after "Completed" (the webhook lags the MTA): the page keeps polling.
    await expect(page.getByTestId("stat-delivered-value")).toHaveText("3", { timeout: 60_000 });
  });

  await test.step("the campaign's numbers show on the dashboard", async () => {
    await page.getByRole("link", { name: "Dashboard" }).click();
    const row = page.getByRole("row", { name: new RegExp(`E2E campaign ${runId}`) });
    await expect(row).toContainText("3 / 3");
    await expect(page.getByText("Delivered per day")).toBeVisible();
  });

  await test.step("operators cannot open admin screens", async () => {
    await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
    const res = await page.goto("/admin/settings");
    expect(res?.status()).toBe(404);
  });
});
