/**
 * Every DNS record EMS needs per sending domain and for the app domain (ADR-0003, ADR-0008, D-12).
 * Pure: input in, record list out, so the same list drives the printed table, the zone file,
 * the verifier and the Cloudflare sync.
 */

export type RecordType = "A" | "TXT" | "MX";

export interface DnsRecord {
  /** Cloudflare zone (the registered domain) the record lives in. */
  zone: string;
  type: RecordType;
  /** Fully qualified name, no trailing dot. */
  name: string;
  content: string;
  /** MX only. */
  priority?: number;
  /** Plain-language reason, shown in the table. */
  purpose: string;
  /**
   * "ems": created and kept in sync by `pnpm dns:apply`.
   * "email-routing": created by Cloudflare when Email Routing is enabled (D9); listed and verified
   * only, never written by EMS.
   */
  managedBy: "ems" | "email-routing";
}

export interface PtrRecord {
  ip: string;
  hostname: string;
  pairNumber: number;
}

export interface DnsPairInput {
  number: number;
  domain: string;
  ip: string;
  hostname: string;
  dkimSelector: string;
  /** Base64 SPKI; null until `pnpm dkim:generate --apply` ran. */
  dkimPublicKey: string | null;
}

export interface DnsConfig {
  /** The domain that serves the dashboard and receives bounces/reports (D2: extremetop.site). */
  appDomain: string;
  /** Public IPv4 of the app server (.39). */
  appServerIp: string;
  /** Tracking host for a sending domain, from TRACKING_BASE_URL (`https://track.{domain}`). */
  trackingHost: (domain: string) => string;
  /** DMARC aggregate report address (D9: dmarc@<app domain>, forwarded by Email Routing). */
  dmarcRua: string;
}

/** Cloudflare Email Routing's SPF include (it adds the matching MX records itself). */
export const EMAIL_ROUTING_SPF = "include:_spf.mx.cloudflare.net";
const EMAIL_ROUTING_MX = [
  { host: "route1.mx.cloudflare.net", priority: 13 },
  { host: "route2.mx.cloudflare.net", priority: 86 },
  { host: "route3.mx.cloudflare.net", priority: 24 },
];

export const appHosts = (appDomain: string) => ({
  app: `app.${appDomain}`,
  mx: `mx.${appDomain}`,
});

export function dkimTxt(publicKey: string): string {
  return `v=DKIM1; k=rsa; p=${publicKey}`;
}

function emailRoutingMx(zone: string): DnsRecord[] {
  return EMAIL_ROUTING_MX.map((mx) => ({
    zone,
    type: "MX" as const,
    name: zone,
    content: mx.host,
    priority: mx.priority,
    purpose: "Email Routing: forwards postmaster@, abuse@, replies (added by Cloudflare)",
    managedBy: "email-routing" as const,
  }));
}

export interface BuiltRecords {
  records: DnsRecord[];
  ptr: PtrRecord[];
  /** Domains whose DKIM key is not generated yet (their DKIM record is missing). */
  missingDkim: string[];
}

export function buildRecords(pairs: readonly DnsPairInput[], config: DnsConfig): BuiltRecords {
  const { appDomain, appServerIp } = config;
  const hosts = appHosts(appDomain);
  const records: DnsRecord[] = [];
  const missingDkim: string[] = [];

  // App domain (never sends mail).
  records.push(
    {
      zone: appDomain,
      type: "A",
      name: hosts.app,
      content: appServerIp,
      purpose: "EMS dashboard",
      managedBy: "ems",
    },
    {
      zone: appDomain,
      type: "A",
      name: hosts.mx,
      content: appServerIp,
      purpose: "Inbound host for bounces and complaint reports (bounce.<domain> MX)",
      managedBy: "ems",
    },
    {
      zone: appDomain,
      type: "TXT",
      name: appDomain,
      content: `v=spf1 ${EMAIL_ROUTING_SPF} -all`,
      purpose: "SPF: this domain sends no mail of its own",
      managedBy: "ems",
    },
    {
      zone: appDomain,
      type: "TXT",
      name: `_dmarc.${appDomain}`,
      content: `v=DMARC1; p=reject; rua=mailto:${config.dmarcRua}`,
      purpose: "DMARC: nobody may send as the app domain",
      managedBy: "ems",
    },
    ...emailRoutingMx(appDomain),
  );

  for (const p of [...pairs].sort((a, b) => a.number - b.number)) {
    const d = p.domain;
    const zone = d;
    const spf = `v=spf1 ip4:${p.ip} -all`;
    records.push(
      {
        zone,
        type: "A",
        name: p.hostname,
        content: p.ip,
        purpose: `Pair ${p.number} sending host (EHLO name, must match the PTR)`,
        managedBy: "ems",
      },
      {
        zone,
        type: "TXT",
        name: p.hostname,
        content: spf,
        purpose: "SPF for the EHLO name",
        managedBy: "ems",
      },
      {
        zone,
        type: "MX",
        name: `bounce.${d}`,
        content: hosts.mx,
        priority: 10,
        purpose: "Bounces and complaint reports come back to EMS",
        managedBy: "ems",
      },
      {
        zone,
        type: "TXT",
        name: `bounce.${d}`,
        content: spf,
        purpose: "SPF for the return path (aligned with the From domain for DMARC)",
        managedBy: "ems",
      },
      {
        zone,
        type: "TXT",
        name: d,
        content: `v=spf1 ip4:${p.ip} ${EMAIL_ROUTING_SPF} -all`,
        purpose: "SPF for the From domain (+ Email Routing)",
        managedBy: "ems",
      },
      {
        zone,
        type: "TXT",
        name: `_dmarc.${d}`,
        content: `v=DMARC1; p=none; rua=mailto:${config.dmarcRua}`,
        purpose: "DMARC: report only while warming up (tighten later)",
        managedBy: "ems",
      },
      {
        zone,
        type: "A",
        name: config.trackingHost(d),
        content: appServerIp,
        purpose: "Open/click tracking and unsubscribe links (D-12)",
        managedBy: "ems",
      },
      ...emailRoutingMx(zone),
      {
        zone: appDomain,
        type: "TXT",
        name: `${d}._report._dmarc.${appDomain}`,
        content: "v=DMARC1",
        purpose: `Lets ${d} send DMARC reports to ${config.dmarcRua}`,
        managedBy: "ems",
      },
    );
    if (p.dkimPublicKey) {
      records.push({
        zone,
        type: "TXT",
        name: `${p.dkimSelector}._domainkey.${d}`,
        content: dkimTxt(p.dkimPublicKey),
        purpose: "DKIM public key (signature check)",
        managedBy: "ems",
      });
    } else {
      missingDkim.push(d);
    }
  }

  const ptr = [...pairs]
    .sort((a, b) => a.number - b.number)
    .map((p) => ({ ip: p.ip, hostname: p.hostname, pairNumber: p.number }));
  return { records, ptr, missingDkim };
}

/** TXT value as quoted strings of at most 255 bytes each (DKIM keys are longer). */
export function quoteTxt(value: string): string {
  return (value.match(/.{1,255}/g) ?? [""])
    .map((chunk) => `"${chunk.replaceAll('"', '\\"')}"`)
    .join(" ");
}

/** BIND-style zone lines, one block per zone. TXT values are split into 255-byte strings. */
export function toZoneFile(records: readonly DnsRecord[]): string {
  const zones = [...new Set(records.map((r) => r.zone))];
  return zones
    .map((zone) => {
      const lines = records
        .filter((r) => r.zone === zone)
        .map((r) => {
          const name = `${r.name}.`;
          if (r.type === "MX") return `${name} 3600 IN MX ${r.priority ?? 10} ${r.content}.`;
          if (r.type === "TXT") return `${name} 3600 IN TXT ${quoteTxt(r.content)}`;
          return `${name} 3600 IN A ${r.content}`;
        });
      return [`; ---- ${zone} ----`, ...lines].join("\n");
    })
    .join("\n\n");
}

/** Builds the tracking-host function from TRACKING_BASE_URL (`https://track.{domain}`). */
export function trackingHostFrom(trackingBaseUrl: string): (domain: string) => string {
  if (!trackingBaseUrl.includes("{domain}")) return (domain) => `track.${domain}`;
  return (domain) => new URL(trackingBaseUrl.replaceAll("{domain}", domain)).hostname;
}
