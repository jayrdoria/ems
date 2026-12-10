import { createServer, type Server } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { parseServerEnv } from "@/lib/env";
import { dnsConfigFromEnv, loadDnsPairs } from "@/server/dns/load";
import { buildRecords } from "@/server/dns/records";
import type { DnsLookup } from "@/server/dns/verify";
import { createCampaignFixture } from "../../../tests/fixtures/db";
import { runGoLiveChecks, smtpRcptProbe } from "./checks";

afterAll(() => prisma.$disconnect());

describe("smtpRcptProbe", () => {
  let server: Server;
  let port = 0;
  const seen: string[] = [];
  beforeAll(async () => {
    server = createServer((c) => {
      c.write("220 mx.test ESMTP\r\n");
      c.on("data", (d: Buffer) => {
        const line = d.toString().trim();
        seen.push(line);
        if (line.startsWith("EHLO")) c.write("250-mx.test\r\n250 SIZE 1000\r\n");
        else if (line.startsWith("MAIL")) c.write("250 ok\r\n");
        else if (line.includes("refused@")) c.write("550 5.1.1 no such user\r\n");
        else if (line.startsWith("RCPT")) c.write("250 accepted\r\n");
        else if (line.startsWith("QUIT")) c.end("221 bye\r\n");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => server.close());

  it("accepts without ever sending DATA", async () => {
    expect((await smtpRcptProbe("127.0.0.1", "postmaster@bounce.one.test", port)).ok).toBe(true);
    expect(seen.some((l) => l.startsWith("DATA"))).toBe(false);
  });

  it("reports a refused recipient", async () => {
    const r = await smtpRcptProbe("127.0.0.1", "refused@bounce.one.test", port);
    expect(r).toEqual({ ok: false, detail: "550 5.1.1 no such user" });
  });
});

describe("runGoLiveChecks (external, with fakes)", () => {
  it("passes DNS, TLS, inbound MX and proxies for pairs that are fully set up, and flags missing brand identity", async () => {
    await createCampaignFixture(prisma, { recipients: 1 });
    const env = parseServerEnv({
      ...process.env,
      APP_DOMAIN: "ems-app.test",
      APP_SERVER_IP: "192.0.2.39",
      TRACKING_BASE_URL: "https://track.{domain}",
    });
    // Every non-disabled pair in the test DB answers exactly its generated records.
    const built = buildRecords(await loadDnsPairs(prisma), dnsConfigFromEnv(env));
    const nx = () => Object.assign(new Error("nx"), { code: "ENOTFOUND" });
    const of = (type: string, name: string) =>
      built.records.filter((r) => r.type === type && r.name === name);
    const dns: DnsLookup = {
      resolve4: async (n) => of("A", n).map((r) => r.content),
      resolveTxt: async (n) => {
        const found = of("TXT", n).map((r) => [r.content]);
        if (!found.length) throw nx();
        return found;
      },
      resolveMx: async (n) =>
        of("MX", n).map((r) => ({ exchange: r.content, priority: r.priority ?? 10 })),
      reverse: async (ip) => built.ptr.filter((p) => p.ip === ip).map((p) => p.hostname),
    };

    const lines = await runGoLiveChecks({
      db: prisma,
      env,
      rawEnv: process.env,
      external: true,
      dns,
      probe: async () => ({ ok: true }),
      fetchImpl: (async () => new Response(null, { status: 200 })) as typeof fetch,
      smtpProbe: async () => ({ ok: true }),
    });
    const byArea = (prefix: string) => lines.filter((l) => l.area.startsWith(prefix));

    // DKIM keys are missing in the test DB (no key files): DNS lines name that, nothing else.
    for (const l of byArea("dns pair")) {
      if (l.status === "fail") expect(l.detail).toMatch(/domainkey|DKIM/i);
    }
    expect(byArea("https").every((l) => l.status === "pass")).toBe(true);
    expect(byArea("proxy pair").every((l) => l.status === "pass")).toBe(true);
    expect(byArea("inbound bounces")[0]?.status).toBe("pass");
    expect(lines.filter((l) => l.area === "manual")).toHaveLength(3);
    expect(
      lines.some(
        (l) =>
          l.area.startsWith("brand") && l.status === "fail" && /Reply-To|postal/.test(l.detail),
      ),
    ).toBe(true);
  });
});
