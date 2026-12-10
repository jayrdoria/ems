import type { PrismaClient } from "@prisma/client";
import { resolve4 } from "node:dns/promises";
import { isIPv4 } from "node:net";
import { logger } from "@/lib/logger";
import { notify, type Alerter } from "@/server/alerts/alerts";
import { parseUtcDay } from "@/server/time";

/**
 * Daily blocklist check (EMS-PLAN §14) for every pair's IP and domain. The result is written to
 * the pair's DomainHealthSnapshot for the day being judged, so the nightly warmup gates (which
 * already PAUSE a listed pair) see it; a listing also sends an alert straight away.
 *
 * Uses the server's own resolver: Spamhaus refuses queries that arrive through public
 * resolvers (8.8.8.8, 1.1.1.1) and answers 127.255.255.x instead, which counts as "unknown",
 * never as listed.
 */

interface ListSpec {
  zone: string;
  kind: "ip" | "domain";
  /** Answers that mean "listed"; anything else in 127.0.0.0/8 is a query error. */
  listed: (answer: string) => boolean;
}

export const BLOCKLISTS: readonly ListSpec[] = [
  // ZEN = SBL + XBL + PBL; 127.0.0.2–11 are listings
  { zone: "zen.spamhaus.org", kind: "ip", listed: (a) => /^127\.0\.0\.(?:[2-9]|1[01])$/.test(a) },
  { zone: "b.barracudacentral.org", kind: "ip", listed: (a) => a === "127.0.0.2" },
  { zone: "bl.spamcop.net", kind: "ip", listed: (a) => a === "127.0.0.2" },
  // DBL: 127.0.1.2–99 are listings, 127.0.1.255 / 127.255.255.x are errors
  {
    zone: "dbl.spamhaus.org",
    kind: "domain",
    listed: (a) => /^127\.0\.1\.(?:[2-9]|[1-9]\d)$/.test(a),
  },
];

export type Lookup = (name: string) => Promise<string[]>;

const reverseIp = (ip: string) => ip.split(".").reverse().join(".");

export interface BlocklistResult {
  ip: string;
  domain: string;
  listings: string[];
  /** Lists that could not be queried (timeouts, refused). */
  unknown: string[];
}

export async function checkBlocklists(
  target: { ip: string; domain: string },
  lookup: Lookup = resolve4,
): Promise<BlocklistResult> {
  const result: BlocklistResult = { ...target, listings: [], unknown: [] };
  await Promise.all(
    BLOCKLISTS.map(async (list) => {
      if (list.kind === "ip" && !isIPv4(target.ip)) return; // pairs send over IPv4 only
      const name = `${list.kind === "ip" ? reverseIp(target.ip) : target.domain}.${list.zone}`;
      try {
        const answers = await lookup(name);
        if (answers.some(list.listed)) result.listings.push(`${list.zone} (${answers.join(", ")})`);
        else if (answers.length) result.unknown.push(`${list.zone} (${answers.join(", ")})`);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOTFOUND" && code !== "ENODATA")
          result.unknown.push(`${list.zone} (${code ?? "error"})`);
      }
    }),
  );
  result.listings.sort();
  result.unknown.sort();
  return result;
}

export async function runBlocklistCheck(
  deps: { db: PrismaClient; lookup?: Lookup; alert?: Alerter },
  dayString: string,
): Promise<(BlocklistResult & { number: number })[]> {
  const day = parseUtcDay(dayString);
  const pairs = await deps.db.sendingPair.findMany({
    where: { status: { in: ["ACTIVE", "PAUSED"] } },
    include: { ip: true, domain: true },
    orderBy: { number: "asc" },
  });
  const results: (BlocklistResult & { number: number })[] = [];
  for (const pair of pairs) {
    const r = await checkBlocklists({ ip: pair.ip.address, domain: pair.domain.name }, deps.lookup);
    const blocklisted =
      r.listings.length > 0 ? true : r.unknown.length === BLOCKLISTS.length ? null : false;
    await deps.db.domainHealthSnapshot.upsert({
      where: { pairId_day: { pairId: pair.id, day } },
      update: { blocklisted },
      create: { pairId: pair.id, day, dailyCap: 0, blocklisted },
    });
    if (r.listings.length) {
      logger.warn("pair is on a blocklist", {
        pairId: pair.id,
        number: pair.number,
        listings: r.listings,
      });
      await (deps.alert ?? notify)({
        key: `blocklist:${pair.id}:${dayString}`,
        severity: "critical",
        subject: `Pair ${pair.number} (${pair.ip.address} / ${pair.domain.name}) is on a blocklist`,
        body: `Listed on: ${r.listings.join(", ")}.\nThe nightly warmup check pauses this pair.\nRunbook: docs/runbooks/blocklist-hit.md`,
      });
    }
    results.push({ ...r, number: pair.number });
  }
  return results;
}
