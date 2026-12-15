import type { PrismaClient } from "@prisma/client";
import { Socket } from "node:net";
import type { ServerEnv } from "@/lib/env";
import { dnsConfigFromEnv, loadDnsPairs } from "@/server/dns/load";
import { buildRecords } from "@/server/dns/records";
import { domainsPassing, publicResolver, verifyRecords, type DnsLookup } from "@/server/dns/verify";
import {
  proxyAuthFromEnv,
  proxyTarget,
  socks5Probe,
  type ProbeOutcome,
} from "@/server/pairs/probe";
import { deployCheck, deployCheckDb } from "@/server/security/deploy-check";
import { getSetting } from "@/server/settings/service";

/**
 * Go-live check (`pnpm golive:check`): everything that must be true before the first real email.
 * Read-only: it sends no mail (the inbound MX test stops after RCPT TO) and changes nothing.
 * External checks (DNS, TLS, inbound MX, proxies) are "skip" when run off the production server.
 */

export type Status = "pass" | "fail" | "warn" | "skip";
export interface CheckLine {
  area: string;
  status: Status;
  detail: string;
}

export interface GoLiveDeps {
  db: PrismaClient;
  env: ServerEnv;
  rawEnv: Record<string, string | undefined>;
  external: boolean;
  dns?: DnsLookup;
  probe?: (host: string, port: number) => Promise<ProbeOutcome>;
  fetchImpl?: typeof fetch;
  smtpProbe?: (host: string, rcpt: string) => Promise<ProbeOutcome>;
}

/** EHLO → MAIL FROM:<> → RCPT TO → QUIT. Never sends DATA, so no message is delivered. */
export function smtpRcptProbe(
  host: string,
  rcpt: string,
  port = 25,
  timeoutMs = 15_000,
): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const steps = [
      "EHLO golive-check.ems\r\n",
      "MAIL FROM:<>\r\n",
      `RCPT TO:<${rcpt}>\r\n`,
      "QUIT\r\n",
    ];
    let buffer = "";
    let step = 0;
    let settled = false;
    const done = (o: ProbeOutcome) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(o);
    };
    socket.setTimeout(timeoutMs, () => done({ ok: false, detail: "timeout" }));
    socket.once("error", (e: NodeJS.ErrnoException) =>
      done({ ok: false, detail: e.code ?? e.message }),
    );
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      // a reply is complete when its last line has "NNN " (space, not dash)
      const lines = buffer.split("\r\n").filter(Boolean);
      const last = lines.at(-1) ?? "";
      if (!/^\d{3} /.test(last)) return;
      buffer = "";
      const code = Number(last.slice(0, 3));
      if (code >= 400) return done({ ok: false, detail: last.slice(0, 120) });
      if (step === 3) {
        socket.write("QUIT\r\n");
        return done({ ok: true, detail: `RCPT accepted: ${last.slice(0, 80)}` });
      }
      socket.write(steps[step] ?? "QUIT\r\n");
      step++;
    });
    socket.connect(port, host);
  });
}

export async function runGoLiveChecks(deps: GoLiveDeps): Promise<CheckLine[]> {
  const out: CheckLine[] = [];
  const add = (area: string, status: Status, detail: string) => out.push({ area, status, detail });
  const { db, env: e } = deps;

  // 1. Environment + database consistency (same rules as every deploy).
  const env = deployCheck(e, deps.rawEnv, { allowPasswordLogin: false });
  const dbCheck = await deployCheckDb(db, e);
  for (const msg of [...env.errors, ...dbCheck.errors]) add("deploy check", "fail", msg);
  for (const msg of [...env.warnings, ...dbCheck.warnings]) add("deploy check", "warn", msg);
  if (!env.errors.length && !dbCheck.errors.length)
    add("deploy check", "pass", "environment, pairs, DKIM files and KumoMTA config agree");

  // 2. Alerts must reach someone before real sending.
  if (e.ALERT_SMTP_URL && e.ALERT_EMAIL_TO.length)
    add(
      "alerts",
      "pass",
      `email alerts to ${e.ALERT_EMAIL_TO.length} address(es) (test: pnpm alert:send --test)`,
    );
  else add("alerts", "fail", "email alerts are not configured (ALERT_SMTP_URL, ALERT_EMAIL_TO)");

  // 3. Brands: sender identity (OQ-8). A reminder, not a blocker (owner, 2026-12-11): without a
  // Reply-To, replies go to the From address, which Email Routing forwards; add the postal address
  // before real campaigns.
  for (const b of await db.brand.findMany({ orderBy: { slug: "asc" } })) {
    const missing = [!b.replyTo && "Reply-To", !b.postalAddress && "postal address"].filter(
      Boolean,
    );
    add(
      `brand ${b.slug}`,
      missing.length ? "warn" : "pass",
      missing.length
        ? `missing ${missing.join(" and ")} (OQ-8, add before real campaigns): edit private/brands.production.json, prod:bootstrap --apply`
        : `From "${b.fromName}", Reply-To + postal address set`,
    );
  }

  // 4. Settings that matter on day 1.
  const allowlist = await getSetting(db, "testSend.allowlist");
  add(
    "test inboxes",
    allowlist.length ? "pass" : "warn",
    allowlist.length
      ? `${allowlist.length} test inbox(es) for placement tests`
      : "no test inboxes: add yours in Admin → Settings before the first test send",
  );
  const plan = await db.warmupPlan.findFirst({
    where: { isDefault: true },
    include: { stages: true },
  });
  add(
    "warmup plan",
    plan?.stages.length ? "pass" : "fail",
    plan
      ? `"${plan.name}", ${plan.stages.length} stages`
      : "no default warmup plan (prod:bootstrap --apply)",
  );

  const pairs = await db.sendingPair.findMany({
    include: { domain: true, ip: true },
    orderBy: { number: "asc" },
  });
  if (pairs.length === 0) add("pairs", "fail", "no pairs registered (pairs:register --apply)");
  for (const p of pairs.filter((x) => x.status === "ACTIVE"))
    add(`pair ${p.number}`, "pass", `ACTIVE, warmup day ${p.warmupDay ?? 1}`);

  // 5. External: DNS + PTR, TLS, inbound MX, proxies.
  if (!deps.external) {
    add("dns / tls / mx / proxies", "skip", "skipped (local): run on the production server");
  } else {
    const config = dnsConfigFromEnv(e);
    const dnsPairs = await loadDnsPairs(db);
    const built = buildRecords(dnsPairs, config);
    const domains = dnsPairs.map((p) => p.domain);
    const results = await verifyRecords(
      built.records,
      built.ptr,
      deps.dns ?? publicResolver(),
      domains,
    );
    const passing = new Set(domainsPassing(results, domains));
    for (const p of dnsPairs) {
      const failed = results.filter((r) => r.domain === p.domain && !r.ok);
      add(
        `dns pair ${p.number}`,
        failed.length ? "fail" : "pass",
        failed.length
          ? `${p.domain}: ${failed.map((f) => f.check.split(" (")[0]).join("; ")} (pnpm dns:verify for details)`
          : `${p.domain}: SPF, DKIM, DMARC, MX, A, PTR ok`,
      );
    }
    const appRecords = results.filter((r) => r.domain === config.appDomain && !r.ok);
    add(
      "dns app domain",
      appRecords.length ? "fail" : "pass",
      appRecords.length ? appRecords.map((r) => r.check).join("; ") : `${config.appDomain} ok`,
    );

    const fetchImpl = deps.fetchImpl ?? fetch;
    const tls = async (url: string, expectStatus: number) => {
      try {
        const res = await fetchImpl(url, {
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        return res.status === expectStatus ? null : `HTTP ${res.status}`;
      } catch (err) {
        return err instanceof Error
          ? err.cause instanceof Error
            ? err.cause.message
            : err.message
          : String(err);
      }
    };
    const appErr = await tls(`${e.APP_URL}/api/health`, 200);
    add(
      "https app",
      appErr ? "fail" : "pass",
      appErr ? `${e.APP_URL}: ${appErr}` : `${e.APP_URL} valid certificate`,
    );
    for (const p of dnsPairs) {
      const host = config.trackingHost(p.domain);
      const err = await tls(`https://${host}/api/v1/t/o/golive-check`, 200);
      add(
        `https track pair ${p.number}`,
        err ? "fail" : "pass",
        err ? `${host}: ${err} (ems certs)` : `${host} valid certificate`,
      );
    }

    const smtp = deps.smtpProbe ?? ((host: string, rcpt: string) => smtpRcptProbe(host, rcpt));
    const mxHost = `mx.${config.appDomain}`;
    for (const p of dnsPairs.slice(0, 1)) {
      const r = await smtp(mxHost, `postmaster@bounce.${p.domain}`);
      add(
        "inbound bounces",
        r.ok ? "pass" : "fail",
        r.ok
          ? `${mxHost}:25 accepts mail for bounce.${p.domain}`
          : `${mxHost}:25: ${r.detail ?? "refused"} (port 25 open? KumoMTA up?)`,
      );
    }

    const auth = proxyAuthFromEnv(e);
    const probe =
      deps.probe ?? ((host: string, port: number) => socks5Probe(host, port, undefined, auth));
    for (const p of pairs.filter((x) => x.status !== "DISABLED")) {
      const t = proxyTarget(e.KUMO_PROXY_ADDRESS, { ip: p.ip.address, number: p.number });
      const r = await probe(t.host, t.port);
      add(
        `proxy pair ${p.number}`,
        r.ok ? "pass" : p.number === 10 ? "warn" : "fail",
        r.ok
          ? `KumoProxy ${t.host}:${t.port} answers${auth ? " and accepts the login" : ""}`
          : `KumoProxy ${t.host}:${t.port}: ${r.detail ?? "no answer"}`,
      );
    }
    if (pairs[0] && !passing.has(pairs[0].domain.name))
      add("pair 1", "fail", "pair 1's DNS is not complete: it cannot be activated yet");
  }

  // 6. Not checkable by software (owner's business items).
  add("manual", "warn", "written confirmation from Leaseweb that bulk email is allowed (OQ-3)");
  add("manual", "warn", "list origin and consent confirmed in writing (OQ-5)");
  add(
    "manual",
    "warn",
    "off-server database backup (D5, deferred): set it up before the first real campaign",
  );
  return out;
}
