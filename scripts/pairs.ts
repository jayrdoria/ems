/**
 * Sending pairs from the command line.
 *
 *   pnpm pairs:register --file private/pairs.production.json            dry run
 *   pnpm pairs:register --file private/pairs.production.json --apply    create (all or nothing)
 *   pnpm pairs:list
 *
 * Registration only creates DRAFT pairs (domain PENDING_DNS) with the default warmup plan.
 * `--allow-reserved-ips` accepts private/TEST-NET addresses for local tests; refused in production.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { cliArgs } from "@/lib/cli-args";
import { prisma } from "@/lib/db";
import { applyRegistration, pairFileSchema, planRegistration } from "@/server/pairs/register";

async function register(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      file: { type: "string", default: "private/pairs.production.json" },
      apply: { type: "boolean", default: false },
      "allow-reserved-ips": { type: "boolean", default: false },
    },
  });
  if (values["allow-reserved-ips"] && process.env.NODE_ENV === "production") {
    throw new Error("--allow-reserved-ips is for local tests only");
  }
  const file = pairFileSchema.parse(JSON.parse(await readFile(values.file, "utf8")));
  const plan = await planRegistration(prisma, file, {
    allowReservedIps: values["allow-reserved-ips"],
  });

  for (const r of plan.rows) {
    const brand = r.brandSlug ?? "shared";
    console.info(
      `pair ${String(r.number).padStart(2)}  ${r.ip.padEnd(15)}  ${r.hostname.padEnd(28)}  ${brand.padEnd(8)}  ${r.action}${r.note ? `  (${r.note})` : ""}`,
    );
    for (const e of r.errors) console.info(`    ✗ ${e}`);
  }
  if (!plan.ok) {
    process.exitCode = 1;
    console.error("\nNothing changed: fix the errors above.");
    return;
  }
  const creating = plan.rows.filter((r) => r.action === "create").length;
  if (!values.apply) {
    console.info(`\nDry run: ${creating} to create. Re-run with --apply to write.`);
    return;
  }
  const defaultPlan = await prisma.warmupPlan.findFirst({ where: { isDefault: true } });
  if (!defaultPlan)
    console.warn("warning: no default warmup plan (run prod:bootstrap); pairs get none");
  const created = await applyRegistration(prisma, plan, {
    warmupPlanId: defaultPlan?.id ?? null,
    source: "cli:pairs-register",
  });
  console.info(`\nCreated ${created.length} pair(s) as DRAFT: ${created.join(", ") || "none"}.`);
  console.info("Next: pnpm dkim:generate --apply, then pnpm dns:records.");
}

async function list(): Promise<void> {
  const pairs = await prisma.sendingPair.findMany({
    orderBy: { number: "asc" },
    include: { domain: true, ip: true, brand: true, warmupPlan: true },
  });
  if (pairs.length === 0) console.info("No pairs registered.");
  for (const p of pairs) {
    console.info(
      [
        `pair ${String(p.number).padStart(2)}`,
        p.ip.address.padEnd(15),
        p.hostname.padEnd(28),
        p.status.padEnd(8),
        `domain ${p.domain.status}`.padEnd(19),
        `dkim ${p.domain.dkimPublicKey ? "yes" : "no "}`,
        (p.brand?.slug ?? "shared").padEnd(8),
        p.warmupDay ? `day ${p.warmupDay}` : "",
        p.pausedReason ? `paused: ${p.pausedReason}` : "",
      ]
        .filter(Boolean)
        .join("  "),
    );
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = cliArgs();
  if (command === "register") return register(cliArgs(rest));
  if (command === "list") return list();
  throw new Error("Usage: pnpm pairs:register --file <json> [--apply] | pnpm pairs:list");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
