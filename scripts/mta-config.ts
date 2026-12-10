/**
 * Generates KumoMTA's pair, DKIM and bounce-listener files from the pair registry (ADR-0008).
 *
 *   pnpm mta:config            dry run: which files would change
 *   pnpm mta:config --apply    write them (atomically) and make KumoMTA reload them now
 *   --dir <path>               output directory (default KUMO_CONFIG_DIR, /data/kumo-config)
 *   --print <file>             print one generated file (pairs.json, dkim_data.toml, listener_domains.toml)
 *
 * Run it after registering pairs and after `pnpm dkim:generate --apply`.
 */
import { parseArgs } from "node:util";
import { cliArgs } from "@/lib/cli-args";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import {
  buildKumoConfig,
  diffKumoConfig,
  GENERATED_FILES,
  loadKumoPairs,
  writeKumoConfig,
  type GeneratedFile,
} from "@/server/mta/kumo-config";
import { bumpConfigEpoch } from "@/server/mta/client";

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: {
      apply: { type: "boolean", default: false },
      dir: { type: "string" },
      print: { type: "string" },
    },
  });
  const e = env();
  const dir = values.dir ?? e.KUMO_CONFIG_DIR;
  const pairs = await loadKumoPairs(prisma, e.DKIM_KEY_DIR);
  const files = buildKumoConfig(pairs, {
    proxyAddress: e.KUMO_PROXY_ADDRESS,
    proxySourceAddress: e.KUMO_PROXY_SOURCE_ADDRESS,
    kumoDkimPath: e.KUMO_DKIM_PATH,
  });

  if (values.print) {
    if (!GENERATED_FILES.includes(values.print as GeneratedFile)) {
      throw new Error(`--print must be one of ${GENERATED_FILES.join(", ")}`);
    }
    process.stdout.write(files[values.print as GeneratedFile]);
    return;
  }

  console.info(
    `${pairs.length} pair(s): ${pairs.map((p) => `pair-${p.number}${p.hasDkimKey ? "" : " (no DKIM key)"}`).join(", ") || "none"}`,
  );
  for (const d of await diffKumoConfig(dir, files))
    console.info(`${d.name.padEnd(22)} ${d.status}`);
  const missing = pairs.filter((p) => !p.hasDkimKey);
  if (missing.length) {
    console.warn(
      `warning: no DKIM key for ${missing.map((p) => p.domain).join(", ")}: KumoMTA refuses mail from those domains until pnpm dkim:generate --apply and this command run again`,
    );
  }
  if (!values.apply) {
    console.info("\nDry run: nothing written. Re-run with --apply.");
    return;
  }
  await writeKumoConfig(dir, files);
  console.info(`\nWritten to ${dir}.`);
  try {
    await bumpConfigEpoch({
      url: e.MTA_INJECT_URL,
      user: e.MTA_INJECT_USER,
      password: e.MTA_INJECT_PASSWORD,
    });
    console.info("KumoMTA reloaded its configuration.");
  } catch (err) {
    console.warn(
      `KumoMTA could not be told to reload (${err instanceof Error ? err.message : String(err)}); it picks the files up within 5 minutes.`,
    );
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
