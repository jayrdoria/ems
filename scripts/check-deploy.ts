/**
 * Deploy gate: `pnpm check:deploy [--allow-password-login] [--db]` with the production
 * environment loaded. Exits 1 on any error. Values are never printed, only key names.
 * `--db` also checks pairs, DKIM keys and the generated KumoMTA config (after migrations).
 */
import { cliArgs } from "@/lib/cli-args";
import { parseArgs } from "node:util";
import { parseServerEnv } from "@/lib/env";
import { deployCheck, deployCheckDb } from "@/server/security/deploy-check";

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: {
      "allow-password-login": { type: "boolean", default: false },
      db: { type: "boolean", default: false },
    },
  });
  const e = parseServerEnv(process.env);
  const result = deployCheck(e, process.env, {
    allowPasswordLogin: values["allow-password-login"] ?? false,
  });
  if (values.db) {
    const { prisma } = await import("@/lib/db");
    try {
      const db = await deployCheckDb(prisma, e);
      result.errors.push(...db.errors);
      result.warnings.push(...db.warnings);
    } finally {
      await prisma.$disconnect();
    }
  }
  for (const w of result.warnings) console.warn(`WARN  ${w}`);
  for (const err of result.errors) console.error(`ERROR ${err}`);
  if (result.errors.length) {
    console.error(`
Deploy check failed: ${result.errors.length} error(s).`);
    process.exitCode = 1;
  } else {
    console.info("Deploy check passed.");
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
