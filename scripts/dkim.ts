/**
 * DKIM keys for registered sending domains (2048-bit RSA, selector from the domain row).
 *
 *   pnpm dkim:generate                 dry run: which domains need a key
 *   pnpm dkim:generate --apply         create missing keys, store public keys in the DB
 *   pnpm dkim:generate --domain x.com --apply
 *   --dir <path>                       key directory (default DKIM_KEY_DIR, /data/kumo-dkim)
 *
 * Never overwrites a key file. New files are 0600 and, when run as root, owned by KumoMTA's
 * kumod user (uid/gid 999 in the pinned image) so it can sign with them.
 */
import { parseArgs } from "node:util";
import { cliArgs } from "@/lib/cli-args";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { syncDkimKeys } from "@/server/dkim/keys";

const KUMOD = { uid: 999, gid: 999 };

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: {
      apply: { type: "boolean", default: false },
      domain: { type: "string" },
      dir: { type: "string" },
    },
  });
  const rows = await syncDkimKeys(prisma, {
    dir: values.dir ?? env().DKIM_KEY_DIR,
    domain: values.domain?.trim().toLowerCase(),
    apply: values.apply,
    owner: KUMOD,
  });
  if (rows.length === 0) console.info("No registered domains.");
  for (const r of rows) console.info(`${r.domain.padEnd(24)} ${r.action.padEnd(13)} ${r.detail}`);
  const pending = rows.filter((r) => r.action !== "unchanged").length;
  if (!values.apply) {
    console.info(`\nDry run: ${pending} to change. Re-run with --apply to write.`);
  } else if (pending) {
    console.info(
      "\nDone. Next: pnpm dns:records (publish the DKIM TXT records), then pnpm mta:config --apply.",
    );
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
