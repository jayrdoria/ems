import { BlockList, isIP } from "node:net";

/**
 * Optional dashboard IP allowlist (DASHBOARD_IP_ALLOWLIST: comma-separated IPs and CIDRs).
 * Unset = everyone may reach the login page (auth still applies). Public endpoints
 * (tracking, unsubscribe, MTA webhook) are never restricted: recipients and the MTA use them.
 * The client IP comes from Nginx's X-Real-IP, so this is only meaningful behind the proxy.
 */
export interface IpAllowlist {
  allows(ip: string): boolean;
  readonly size: number;
}

export function parseIpAllowlist(raw: string | undefined): IpAllowlist | null {
  const entries = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) return null;
  const list = new BlockList();
  for (const entry of entries) {
    const [addr, bits] = entry.split("/");
    const family = isIP(addr ?? "");
    if (!addr || family === 0) throw new Error(`DASHBOARD_IP_ALLOWLIST: invalid entry "${entry}"`);
    const type = family === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) list.addAddress(addr, type);
    else {
      const prefix = Number(bits);
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > (family === 6 ? 128 : 32)) {
        throw new Error(`DASHBOARD_IP_ALLOWLIST: invalid prefix in "${entry}"`);
      }
      list.addSubnet(addr, prefix, type);
    }
  }
  return {
    size: entries.length,
    allows(ip: string) {
      // IPv4-mapped IPv6 ("::ffff:1.2.3.4") is how Node often reports IPv4 clients.
      const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
      const family = isIP(v4);
      return family !== 0 && list.check(v4, family === 6 ? "ipv6" : "ipv4");
    },
  };
}

let cached: { raw: string | undefined; list: IpAllowlist | null } | undefined;

/** The allowlist from the environment, parsed once (invalid entries are caught at boot). */
export function dashboardIpAllowlist(): IpAllowlist | null {
  const raw = process.env.DASHBOARD_IP_ALLOWLIST;
  if (!cached || cached.raw !== raw) cached = { raw, list: parseIpAllowlist(raw) };
  return cached.list;
}
