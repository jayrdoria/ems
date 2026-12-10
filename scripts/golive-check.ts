/**
 * Go-live check: everything that must be true before pair 1 sends its first real email.
 * Read-only; sends no mail. External checks run only in production (or with --external).
 *
 *   pnpm golive:check            (on the app server: sudo ems golive:check)
 *   pnpm golive:check --external
 */
import { parseArgs } from "node:util";
import { cliArgs } from "@/lib/cli-args";
import { prisma } from "@/lib/db";
import { parseServerEnv } from "@/lib/env";
import { runGoLiveChecks, type Status } from "@/server/golive/checks";

const LABEL: Record<Status, string> = { pass: "PASS", fail: "FAIL", warn: "WARN", skip: "SKIP" };

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: { external: { type: "boolean", default: false } },
  });
  const e = parseServerEnv(process.env);
  const lines = await runGoLiveChecks({
    db: prisma,
    env: e,
    rawEnv: process.env,
    external: values.external || e.NODE_ENV === "production",
  });
  for (const l of lines) console.info(`${LABEL[l.status]}  ${l.area.padEnd(24)} ${l.detail}`);
  const fails = lines.filter((l) => l.status === "fail").length;
  console.info("");
  if (fails) {
    console.info(`NOT READY: ${fails} item(s) to fix (FAIL lines). WARN lines are reminders.`);
    process.exitCode = 1;
  } else {
    console.info(
      "READY for pair 1: activate it in Admin → Pairs, then follow docs/runbooks/go-live.md.",
    );
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
