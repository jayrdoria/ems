/**
 * DNS for the sending domains and the app domain (D3: Cloudflare).
 *
 *   pnpm dns:records [--domain d] [--format table|zone|json]   what must exist (incl. PTR lines)
 *   pnpm dns:verify  [--domain d] [--mark-active]              check live DNS + PTR + DKIM
 *   pnpm dns:verify  --domain d --mark-active --skip-ptr        TEST ONLY: activate one domain before its
 *                                                              reverse DNS exists (Gmail rejects its mail)
 *   pnpm dns:apply   [--domain d] [--apply]                    create/update in Cloudflare (dry run by default)
 *
 * Needs APP_DOMAIN and APP_SERVER_IP in .env; dns:apply also DNS_PROVIDER_API_TOKEN.
 * `--mark-active` sets a sending domain ACTIVE only when every one of its checks passes
 * (pair activation requires it). Nothing here ever deletes a DNS record.
 */
import { parseArgs } from "node:util";
import { cliArgs } from "@/lib/cli-args";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { audit } from "@/server/audit";
import { applyCloudflareSync, CloudflareClient, planCloudflareSync } from "@/server/dns/cloudflare";
import { dnsConfigFromEnv, loadDnsPairs } from "@/server/dns/load";
import { buildRecords, toZoneFile, type DnsRecord } from "@/server/dns/records";
import { domainsPassing, publicResolver, verifyRecords } from "@/server/dns/verify";

const shorten = (v: string, max = 70) => (v.length > max ? `${v.slice(0, max - 1)}…` : v);

async function build(domain?: string) {
  const config = dnsConfigFromEnv(env());
  const pairs = await loadDnsPairs(prisma, domain);
  return { config, pairs, ...buildRecords(pairs, config) };
}

function printTable(records: readonly DnsRecord[]) {
  for (const zone of [...new Set(records.map((r) => r.zone))]) {
    console.info(`\n== ${zone} ==`);
    for (const r of records.filter((x) => x.zone === zone)) {
      const value = r.type === "MX" ? `${r.priority ?? 10} ${r.content}` : r.content;
      const who = r.managedBy === "email-routing" ? "  [added by Cloudflare Email Routing]" : "";
      console.info(`${r.type.padEnd(4)} ${r.name.padEnd(46)} ${shorten(value)}${who}`);
      console.info(`     ↳ ${r.purpose}`);
    }
  }
}

async function records(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { domain: { type: "string" }, format: { type: "string", default: "table" } },
  });
  const { records: list, ptr, missingDkim } = await build(values.domain);
  if (values.format === "json") {
    console.info(JSON.stringify({ records: list, ptr, missingDkim }, null, 2));
    return;
  }
  if (values.format === "zone") console.info(toZoneFile(list));
  else if (values.format === "table") printTable(list);
  else throw new Error("--format must be table, zone or json");

  console.info("\n== Reverse DNS (PTR): set each in the Leaseweb customer portal ==");
  for (const p of ptr) console.info(`${p.ip.padEnd(15)} → ${p.hostname}   (pair ${p.pairNumber})`);
  for (const d of missingDkim) {
    console.warn(
      `warning: ${d} has no DKIM key yet: run pnpm dkim:generate --apply, then this again`,
    );
  }
}

async function verify(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      domain: { type: "string" },
      "mark-active": { type: "boolean", default: false },
      "skip-ptr": { type: "boolean", default: false },
      resolver: { type: "string", default: "1.1.1.1,8.8.8.8" },
    },
  });
  const skipPtr = values["skip-ptr"];
  if (skipPtr && (!values["mark-active"] || !values.domain)) {
    throw new Error(
      "--skip-ptr is for test sends only: use it with --mark-active and one --domain",
    );
  }
  const { records: list, ptr, pairs, missingDkim } = await build(values.domain);
  const sendingDomains = pairs.map((p) => p.domain);
  const results = await verifyRecords(
    list,
    ptr,
    publicResolver(values.resolver.split(",")),
    sendingDomains,
  );

  for (const domain of [...new Set(results.map((r) => r.domain))]) {
    const own = results.filter((r) => r.domain === domain);
    const failed = own.filter((r) => !r.ok);
    console.info(
      `\n${failed.length ? "FAIL" : "PASS"}  ${domain}  (${own.length - failed.length}/${own.length})`,
    );
    for (const r of failed) console.info(`   ✗ ${r.check}: ${r.detail ?? "missing"}`);
  }
  for (const d of missingDkim) console.info(`   ✗ ${d}: no DKIM key generated yet`);

  const passing = domainsPassing(results, sendingDomains).filter((d) => !missingDkim.includes(d));
  console.info(`\n${passing.length}/${sendingDomains.length} sending domain(s) fully pass.`);
  if (results.some((r) => !r.ok) || missingDkim.length) process.exitCode = 1;

  if (values["mark-active"]) {
    const ready = skipPtr
      ? domainsPassing(results, sendingDomains, { ignorePtr: true }).filter(
          (d) => !missingDkim.includes(d),
        )
      : passing;
    if (skipPtr) {
      console.info(
        "\nTEST MODE (--skip-ptr): reverse DNS is ignored. Gmail and Google Workspace reject mail from an IP" +
          " without reverse DNS; use this for test sends only, never for real campaigns.",
      );
    }
    for (const name of ready) {
      const domain = await prisma.sendingDomain.findUniqueOrThrow({ where: { name } });
      if (domain.status !== "PENDING_DNS") continue;
      await prisma.sendingDomain.update({ where: { id: domain.id }, data: { status: "ACTIVE" } });
      await audit(prisma, {
        action: "domain.verified",
        entityType: "sending_domain",
        entityId: domain.id,
        metadata: { source: "cli:dns-verify", domain: name, ...(skipPtr ? { skipPtr: true } : {}) },
      });
      console.info(`marked ${name} ACTIVE (its pair can now be activated in Admin → Pairs)`);
    }
  }
}

async function apply(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { domain: { type: "string" }, apply: { type: "boolean", default: false } },
  });
  const token = env().DNS_PROVIDER_API_TOKEN;
  if (!token)
    throw new Error("Set DNS_PROVIDER_API_TOKEN in .env (Cloudflare token with DNS edit)");
  const { records: list, missingDkim } = await build(values.domain);
  const client = new CloudflareClient(token);
  const items = await planCloudflareSync(client, list);

  for (const i of items) {
    const value =
      i.record.type === "MX" ? `${i.record.priority ?? 10} ${i.record.content}` : i.record.content;
    console.info(
      `${i.action.padEnd(9)} ${i.record.type.padEnd(4)} ${i.record.name.padEnd(46)} ${shorten(value, 50)}${i.detail ? `  (${i.detail})` : ""}`,
    );
  }
  for (const d of missingDkim)
    console.warn(`warning: ${d} has no DKIM key yet; its DKIM record is not included`);
  const count = (a: string) => items.filter((i) => i.action === a).length;
  console.info(
    `\n${count("create")} to create, ${count("update")} to update, ${count("unchanged")} unchanged, ${count("conflict")} conflict(s), ${count("no-zone")} in zones not on Cloudflare yet.`,
  );
  if (count("conflict")) {
    console.info(
      "Conflicts are never overwritten: remove or fix those records in the Cloudflare dashboard, then run again.",
    );
  }
  if (!values.apply) {
    console.info("Dry run: nothing changed. Re-run with --apply to write.");
    return;
  }
  const done = await applyCloudflareSync(client, items);
  await audit(prisma, {
    action: "dns.apply",
    entityType: "dns",
    metadata: { source: "cli:dns-apply", domain: values.domain ?? "all", ...done },
  });
  console.info(
    `Applied: ${done.created} created, ${done.updated} updated. Check with pnpm dns:verify in a few minutes.`,
  );
}

async function main(): Promise<void> {
  const [command, ...rest] = cliArgs();
  const args = cliArgs(rest);
  if (command === "records") return records(args);
  if (command === "verify") return verify(args);
  if (command === "apply") return apply(args);
  throw new Error("Usage: pnpm dns:records | dns:verify | dns:apply (see scripts/dns.ts)");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
