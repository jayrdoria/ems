import type { PrismaClient } from "@prisma/client";
import { BlockList, isIPv4 } from "node:net";
import { z } from "zod";
import { audit } from "@/server/audit";

/**
 * Registering real sending pairs (domain + IPv4 + hostname) from a JSON file. Registration only
 * ever creates: a pair that already exists is reported unchanged when it matches the file and as an
 * error when it differs (changes go through the admin screen, which audits them per field).
 * New pairs start as DRAFT with their domain PENDING_DNS; `pnpm dns:verify --mark-active` and the
 * admin "activate" action take them further.
 */

const RESERVED_V4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  RESERVED_V4.addSubnet(net, prefix, "ipv4");
}

/** True for a routable public IPv4 address (no private, loopback, test or multicast ranges). */
export function isPublicIpv4(address: string): boolean {
  return isIPv4(address) && !RESERVED_V4.check(address, "ipv4");
}

const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
export const domainNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(new RegExp(`^(?:${label}\\.)+[a-z][a-z0-9-]{0,62}[a-z0-9]$`), "not a valid domain name");

export const pairFileSchema = z
  .object({
    pairs: z
      .array(
        z
          .object({
            number: z.number().int().min(1).max(9_999),
            ip: z.string().trim().refine(isIPv4, "must be an IPv4 address"),
            domain: domainNameSchema,
            /** Defaults to mail<number>.<domain> (EHLO name and PTR target). */
            hostname: domainNameSchema.optional(),
            /** Brand slug, or null/absent for a pair shared by all brands (ADR-0005). */
            brand: z.string().trim().toLowerCase().min(1).nullable().optional(),
            /** Free-text note shown in the dry run only (e.g. "stage A", "reserve"). */
            note: z.string().trim().max(100).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export type PairFile = z.infer<typeof pairFileSchema>;
export type PairInput = PairFile["pairs"][number];

export interface RegistrationRow {
  number: number;
  ip: string;
  domain: string;
  hostname: string;
  brandSlug: string | null;
  note?: string;
  action: "create" | "unchanged" | "error";
  errors: string[];
}

export interface RegistrationPlan {
  rows: RegistrationRow[];
  ok: boolean;
}

export interface RegistrationOptions {
  /** Allow private/TEST-NET addresses (local tests only; refused in production by the CLI). */
  allowReservedIps?: boolean;
}

/** Checks the file against itself and the database. Read-only. */
export async function planRegistration(
  db: PrismaClient,
  file: PairFile,
  opts: RegistrationOptions = {},
): Promise<RegistrationPlan> {
  const brands = new Map(
    (await db.brand.findMany({ select: { id: true, slug: true } })).map((b) => [b.slug, b.id]),
  );
  const rows: RegistrationRow[] = file.pairs.map((p) => ({
    number: p.number,
    ip: p.ip,
    domain: p.domain,
    hostname: p.hostname ?? `mail${p.number}.${p.domain}`,
    brandSlug: p.brand ?? null,
    note: p.note,
    action: "create",
    errors: [],
  }));

  const firstRow = new Map<string, number>();
  rows.forEach((r, i) => {
    const keys: [string, string][] = [
      [`number:${r.number}`, `number ${r.number}`],
      [`ip:${r.ip}`, `IP ${r.ip}`],
      [`domain:${r.domain}`, `domain ${r.domain}`],
      [`host:${r.hostname}`, `hostname ${r.hostname}`],
    ];
    for (const [key, what] of keys) {
      const first = firstRow.get(key);
      if (first !== undefined) r.errors.push(`${what} also used by row ${first + 1}`);
      else firstRow.set(key, i);
    }

    if (!opts.allowReservedIps && !isPublicIpv4(r.ip)) {
      r.errors.push(`IP ${r.ip} is not a public IPv4 address`);
    }
    if (
      !r.hostname.endsWith(`.${r.domain}`) ||
      r.hostname.split(".").length !== r.domain.split(".").length + 1
    ) {
      r.errors.push(
        `hostname ${r.hostname} must be one label under ${r.domain} (e.g. mail${r.number}.${r.domain})`,
      );
    }
    if (r.brandSlug && !brands.has(r.brandSlug)) {
      r.errors.push(`brand "${r.brandSlug}" does not exist (run prod:bootstrap first)`);
    }
  });

  const [pairs, domains, ips] = await Promise.all([
    db.sendingPair.findMany({
      where: {
        OR: [
          { number: { in: rows.map((r) => r.number) } },
          { hostname: { in: rows.map((r) => r.hostname) } },
        ],
      },
      include: { domain: true, ip: true, brand: true },
    }),
    db.sendingDomain.findMany({
      where: { name: { in: rows.map((r) => r.domain) } },
      include: { pair: true },
    }),
    db.$queryRaw<{ address: string; pair_number: number | null }[]>`
      SELECT host(i.address) AS address, p.number AS pair_number
      FROM sending_ip i LEFT JOIN sending_pair p ON p.ip_id = i.id
      WHERE host(i.address) = ANY(${rows.map((r) => r.ip)}::text[])`,
  ]);

  for (const r of rows) {
    const existing = pairs.find((p) => p.number === r.number);
    if (existing) {
      const differs: string[] = [];
      if (existing.domain.name !== r.domain) differs.push(`domain is ${existing.domain.name}`);
      if (existing.ip.address !== r.ip) differs.push(`IP is ${existing.ip.address}`);
      if (existing.hostname !== r.hostname) differs.push(`hostname is ${existing.hostname}`);
      if ((existing.brand?.slug ?? null) !== r.brandSlug) {
        differs.push(`brand is ${existing.brand?.slug ?? "shared"}`);
      }
      if (differs.length) {
        r.errors.push(`pair ${r.number} already exists and differs (${differs.join(", ")})`);
      } else if (r.errors.length === 0) {
        r.action = "unchanged";
      }
      continue;
    }
    const hostOwner = pairs.find((p) => p.hostname === r.hostname);
    if (hostOwner) r.errors.push(`hostname ${r.hostname} belongs to pair ${hostOwner.number}`);
    const domain = domains.find((d) => d.name === r.domain);
    if (domain?.pair) r.errors.push(`domain ${r.domain} belongs to pair ${domain.pair.number}`);
    const ip = ips.find((i) => i.address === r.ip);
    if (ip?.pair_number != null) r.errors.push(`IP ${r.ip} belongs to pair ${ip.pair_number}`);
  }

  for (const r of rows) if (r.errors.length) r.action = "error";
  return { rows, ok: rows.every((r) => r.action !== "error") };
}

/**
 * Creates the planned pairs in one transaction (all or nothing). Re-checks inside the
 * transaction by relying on the unique constraints; returns the numbers created.
 */
export async function applyRegistration(
  db: PrismaClient,
  plan: RegistrationPlan,
  opts: { warmupPlanId: string | null; source: string },
): Promise<number[]> {
  if (!plan.ok) throw new Error("The registration has errors; nothing was changed");
  const brands = new Map(
    (await db.brand.findMany({ select: { id: true, slug: true } })).map((b) => [b.slug, b.id]),
  );
  const toCreate = plan.rows.filter((r) => r.action === "create");
  await db.$transaction(async (tx) => {
    for (const r of toCreate) {
      const domain = await tx.sendingDomain.upsert({
        where: { name: r.domain },
        update: {},
        create: { name: r.domain },
      });
      const ip = await tx.sendingIp.upsert({
        where: { address: r.ip },
        update: {},
        create: { address: r.ip },
      });
      const pair = await tx.sendingPair.create({
        data: {
          number: r.number,
          domainId: domain.id,
          ipId: ip.id,
          hostname: r.hostname,
          brandId: r.brandSlug ? (brands.get(r.brandSlug) ?? null) : null,
          status: "DRAFT",
          warmupPlanId: opts.warmupPlanId,
        },
      });
      await audit(tx, {
        action: "pair.register",
        entityType: "sending_pair",
        entityId: pair.id,
        metadata: {
          source: opts.source,
          number: r.number,
          domain: r.domain,
          ip: r.ip,
          hostname: r.hostname,
          brand: r.brandSlug,
        },
      });
    }
  });
  return toCreate.map((r) => r.number);
}
