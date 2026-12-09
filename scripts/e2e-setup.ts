/**
 * Prepares the local dev stack for the Playwright happy path (`pnpm e2e:ui`):
 * - an OPERATOR and an ADMIN test user, each with a fresh random password (rotated every run)
 * - a test inbox on the test-send allowlist (mail only reaches the mock receiver/Mailpit)
 * Credentials go to tests/e2e/.auth/ (gitignored), which the Playwright container reads.
 * Refuses to run in production.
 */
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { hashPassword } from "@/server/auth/password";
import { getSetting } from "@/server/settings/service";

const E2E_OPERATOR = "e2e.operator@example.test";
const E2E_ADMIN = "e2e.admin@example.test";
const E2E_INBOX = "e2e.inbox@example.test";

async function testUser(email: string, role: "OPERATOR" | "ADMIN", name: string) {
  const password = randomBytes(24).toString("base64url");
  const passwordHash = await hashPassword(password);
  await prisma.user.upsert({
    where: { email },
    update: { passwordHash, role, isActive: true },
    create: { email, name, role, passwordHash },
  });
  return { email, password };
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production")
    throw new Error("e2e setup must not run in production");

  const operator = await testUser(E2E_OPERATOR, "OPERATOR", "E2E Operator");
  const admin = await testUser(E2E_ADMIN, "ADMIN", "E2E Admin");

  const allowlist = await getSetting(prisma, "testSend.allowlist");
  if (!allowlist.includes(E2E_INBOX)) {
    const value = [...allowlist, E2E_INBOX];
    await prisma.appSetting.upsert({
      where: { key: "testSend.allowlist" },
      update: { value },
      create: { key: "testSend.allowlist", value },
    });
    await audit(prisma, {
      action: "setting.update",
      entityType: "app_setting",
      entityId: "testSend.allowlist",
      metadata: { value, source: "e2e-setup" },
    });
  }

  const dir = path.join(process.cwd(), "tests", "e2e", ".auth");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "credentials.json"),
    JSON.stringify({ ...operator, inbox: E2E_INBOX, admin }, null, 2),
    { mode: 0o600 },
  );
  console.info(
    `e2e ready: ${operator.email}, ${admin.email} (passwords rotated), ${E2E_INBOX} allowlisted`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
