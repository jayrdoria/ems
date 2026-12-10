import type { PrismaClient } from "@prisma/client";
import type { ServerEnv } from "@/lib/env";
import { trackingHostFrom, type DnsConfig, type DnsPairInput } from "./records";

/** DNS config from the environment; the dns:* commands need APP_DOMAIN and APP_SERVER_IP. */
export function dnsConfigFromEnv(e: ServerEnv): DnsConfig {
  if (!e.APP_DOMAIN || !e.APP_SERVER_IP) {
    throw new Error(
      "Set APP_DOMAIN and APP_SERVER_IP in .env first (the app domain and the app server's public IPv4)",
    );
  }
  return {
    appDomain: e.APP_DOMAIN,
    appServerIp: e.APP_SERVER_IP,
    trackingHost: trackingHostFrom(e.TRACKING_BASE_URL),
    dmarcRua: e.DMARC_RUA ?? `dmarc@${e.APP_DOMAIN}`,
  };
}

/** Every registered pair that is not disabled, optionally one domain only. */
export async function loadDnsPairs(db: PrismaClient, domain?: string): Promise<DnsPairInput[]> {
  const pairs = await db.sendingPair.findMany({
    where: { status: { not: "DISABLED" }, ...(domain ? { domain: { name: domain } } : {}) },
    include: { domain: true, ip: true },
    orderBy: { number: "asc" },
  });
  if (domain && pairs.length === 0) throw new Error(`No active registration for domain ${domain}`);
  return pairs.map((p) => ({
    number: p.number,
    domain: p.domain.name,
    ip: p.ip.address,
    hostname: p.hostname,
    dkimSelector: p.domain.dkimSelector,
    dkimPublicKey: p.domain.dkimPublicKey,
  }));
}
