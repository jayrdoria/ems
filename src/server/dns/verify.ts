import { Resolver } from "node:dns/promises";
import type { DnsRecord, PtrRecord } from "./records";

/** The few lookups the verifier needs; node's Resolver satisfies it, tests pass a fake. */
export interface DnsLookup {
  resolve4(name: string): Promise<string[]>;
  resolveTxt(name: string): Promise<string[][]>;
  resolveMx(name: string): Promise<{ exchange: string; priority: number }[]>;
  reverse(ip: string): Promise<string[]>;
}

export function publicResolver(servers: readonly string[] = ["1.1.1.1", "8.8.8.8"]): DnsLookup {
  const r = new Resolver({ timeout: 5_000, tries: 2 });
  r.setServers([...servers]);
  return r;
}

export interface CheckResult {
  /** The domain the check belongs to (sending domain, or the app domain). */
  domain: string;
  check: string;
  ok: boolean;
  /** What was found when it failed. */
  detail?: string;
  /** Reverse DNS (set at the server provider, not in Cloudflare). */
  ptr?: true;
}

const NOT_FOUND = new Set(["ENOTFOUND", "ENODATA", "ENOTIMP", "NXDOMAIN"]);
const lower = (v: string) => v.toLowerCase().replace(/\.$/, "");
/** Normalizes TXT values: joins chunks, collapses whitespace around ';'. */
const normTxt = (v: string) =>
  v
    .replace(/\s*;\s*/g, "; ")
    .replace(/\s+/g, " ")
    .trim();

async function lookup<T>(fn: () => Promise<T>, empty: T): Promise<{ value: T; error?: string }> {
  try {
    return { value: await fn() };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "";
    if (NOT_FOUND.has(code)) return { value: empty };
    return { value: empty, error: code || String(err) };
  }
}

/** Groups records to the sending domain they belong to (app-domain records → app domain). */
function ownerDomain(r: DnsRecord, sendingDomains: readonly string[]): string {
  return (
    sendingDomains.find(
      (d) => r.name === d || r.name.endsWith(`.${d}`) || r.name.startsWith(`${d}._report.`),
    ) ?? r.zone
  );
}

export async function verifyRecords(
  records: readonly DnsRecord[],
  ptr: readonly PtrRecord[],
  dns: DnsLookup,
  sendingDomains: readonly string[],
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  for (const r of records) {
    const domain = ownerDomain(r, sendingDomains);
    const check = `${r.type} ${r.name}${r.type === "TXT" ? ` (${r.purpose})` : ""}`;
    if (r.type === "A") {
      const { value, error } = await lookup(() => dns.resolve4(r.name), []);
      const ok = value.includes(r.content);
      results.push({
        domain,
        check,
        ok,
        detail: ok
          ? undefined
          : (error ?? `found ${value.join(", ") || "nothing"}, want ${r.content}`),
      });
    } else if (r.type === "MX") {
      const { value, error } = await lookup(() => dns.resolveMx(r.name), []);
      const ok = value.some((mx) => lower(mx.exchange) === lower(r.content));
      results.push({
        domain,
        check: `MX ${r.name} → ${r.content}`,
        ok,
        detail: ok
          ? undefined
          : (error ?? `found ${value.map((m) => m.exchange).join(", ") || "nothing"}`),
      });
    } else {
      const { value, error } = await lookup(() => dns.resolveTxt(r.name), []);
      const found = value.map((chunks) => normTxt(chunks.join("")));
      const want = normTxt(r.content);
      const isSpf = want.startsWith("v=spf1");
      const spfs = found.filter((v) => v.startsWith("v=spf1"));
      let ok = found.includes(want);
      let detail: string | undefined;
      if (isSpf && spfs.length > 1) {
        ok = false;
        detail = `${spfs.length} SPF records (receivers treat that as an error)`;
      } else if (!ok) {
        const related = found.filter((v) => v.split(" ")[0] === want.split(" ")[0]);
        detail = error ?? (related.length ? `found "${related.join('" / "')}"` : "not found");
      }
      results.push({ domain, check, ok, detail });
    }
  }

  for (const p of ptr) {
    const domain = sendingDomains.find((d) => p.hostname.endsWith(`.${d}`)) ?? p.hostname;
    const { value, error } = await lookup(() => dns.reverse(p.ip), []);
    const ok = value.map(lower).includes(lower(p.hostname));
    results.push({
      domain,
      check: `PTR ${p.ip} → ${p.hostname} (set in the Leaseweb portal)`,
      ptr: true,
      ok,
      detail: ok ? undefined : (error ?? `found ${value.join(", ") || "nothing"}`),
    });
  }
  return results;
}

/** Sending domains where every check passed. */
export function domainsPassing(
  results: readonly CheckResult[],
  sendingDomains: readonly string[],
  opts: { ignorePtr?: boolean } = {},
): string[] {
  return sendingDomains.filter((d) => {
    const own = results.filter((r) => r.domain === d && !(opts.ignorePtr && r.ptr));
    return own.length > 0 && own.every((r) => r.ok);
  });
}
