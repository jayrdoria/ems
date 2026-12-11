/**
 * Production base data: brands from a JSON file + the default warmup plan (35k from day 36).
 * Dry run by default; `--apply` writes. Never creates fake data. Safe to run again.
 *
 *   pnpm prod:bootstrap --brands private/brands.production.json
 *   pnpm prod:bootstrap --brands private/brands.production.json --apply
 *   ... --update-plan   also replace the stages of an existing default plan that differs
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { cliArgs } from "@/lib/cli-args";
import { prisma } from "@/lib/db";
import { applyBootstrap, brandFileSchema, planBootstrap } from "@/server/setup/bootstrap";

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: {
      brands: { type: "string", default: "private/brands.production.json" },
      apply: { type: "boolean", default: false },
      "update-plan": { type: "boolean", default: false },
    },
  });
  const file = brandFileSchema.parse(JSON.parse(await readFile(values.brands, "utf8")));
  const plan = await planBootstrap(prisma, file, { updatePlan: values["update-plan"] });

  for (const b of plan.brands) {
    console.info(`brand ${b.slug.padEnd(12)} ${b.action}`);
    for (const c of b.changes) console.info(`    ${c}`);
  }
  console.info(`warmup plan "${plan.warmupPlan.name}" ${plan.warmupPlan.action}`);
  if (plan.warmupPlan.action === "differs") {
    console.info(
      "    stages differ from the code; pass --update-plan to replace them (changes caps of pairs using it)",
    );
  }
  for (const name of plan.otherDefaults)
    console.info(`warmup plan "${name}" loses the default flag`);
  for (const b of file.brands) {
    if (!b.replyTo || !b.postalAddress) {
      console.warn(
        `warning: brand ${b.slug} has no ${!b.replyTo ? "replyTo" : "postalAddress"} yet (OQ-8); golive:check will fail until it is set`,
      );
    }
  }

  if (!values.apply) {
    console.info("\nDry run: nothing changed. Re-run with --apply to write.");
    return;
  }
  const { warmupPlanId } = await applyBootstrap(prisma, file, plan);
  console.info(`\nApplied. Default warmup plan id ${warmupPlanId}.`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
