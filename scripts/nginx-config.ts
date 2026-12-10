/**
 * Nginx site config from the pair registry (dashboard host + one tracking host per pair).
 *
 *   pnpm nginx:config            dry run: hosts, which have certificates, whether the file changes
 *   pnpm nginx:config --apply    write <out>/ems.conf (then reload Nginx: deploy/bin/ems nginx-reload)
 *   pnpm nginx:config --hosts    print the host names, one per line (for certbot)
 *   --out <dir>        default /data/nginx-conf (mounted into the nginx container as conf.d)
 *   --certs <dir>      default /etc/letsencrypt (as mounted in this container and in nginx)
 *
 * Needs APP_URL (dashboard host) and TRACKING_BASE_URL (https://track.{domain}).
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { cliArgs } from "@/lib/cli-args";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { trackingHostFrom } from "@/server/dns/records";
import { buildNginxConfig, hostsWithCertificate } from "@/server/nginx/config";

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: {
      apply: { type: "boolean", default: false },
      hosts: { type: "boolean", default: false },
      out: { type: "string", default: "/data/nginx-conf" },
      certs: { type: "string", default: "/etc/letsencrypt" },
    },
  });
  const e = env();
  const appHost = new URL(e.APP_URL).hostname;
  const trackingHost = trackingHostFrom(e.TRACKING_BASE_URL);
  const pairs = await prisma.sendingPair.findMany({
    where: { status: { not: "DISABLED" } },
    include: { domain: true },
    orderBy: { number: "asc" },
  });
  const trackingHosts = [...new Set(pairs.map((p) => trackingHost(p.domain.name)))];
  const hosts = [appHost, ...trackingHosts];

  if (values.hosts) {
    console.info(hosts.join("\n"));
    return;
  }
  const withCertificate = await hostsWithCertificate(values.certs, hosts);
  const config = buildNginxConfig({
    appHost,
    trackingHosts,
    withCertificate,
    certsPath: "/etc/letsencrypt",
    webroot: "/var/www/certbot",
    upstream: "http://web:3000",
    maxUploadBytes: e.IMPORT_MAX_BYTES,
  });

  for (const h of hosts)
    console.info(
      `${h.padEnd(34)} ${withCertificate.has(h) ? "https" : "http only (no certificate yet)"}`,
    );
  const target = join(values.out, "ems.conf");
  const current = await readFile(target, "utf8").catch(() => null);
  console.info(
    `\n${target}: ${current === null ? "new" : current === config ? "unchanged" : "changed"}`,
  );
  if (!values.apply) {
    console.info("Dry run: nothing written. Re-run with --apply.");
    return;
  }
  await mkdir(values.out, { recursive: true });
  await writeFile(`${target}.tmp`, config, { mode: 0o644 });
  await rename(`${target}.tmp`, target);
  console.info("Written. Reload Nginx to apply: deploy/bin/ems nginx-reload");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
