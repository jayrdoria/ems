import { describe, expect, it, vi } from "vitest";
import {
  CloudflareClient,
  diffZone,
  EMS_COMMENT,
  planCloudflareSync,
  applyCloudflareSync,
  type CfRecord,
} from "./cloudflare";
import {
  buildRecords,
  dkimTxt,
  toZoneFile,
  trackingHostFrom,
  type DnsConfig,
  type DnsPairInput,
} from "./records";
import { domainsPassing, verifyRecords, type DnsLookup } from "./verify";

const KEY = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA" + "x".repeat(348); // gitleaks:allow (test fixture, not a secret)
const config: DnsConfig = {
  appDomain: "app-domain.test",
  appServerIp: "192.0.2.39",
  trackingHost: trackingHostFrom("https://track.{domain}"),
  dmarcRua: "dmarc@app-domain.test",
};
const pairs: DnsPairInput[] = [
  {
    number: 2,
    domain: "two.test",
    ip: "192.0.2.31",
    hostname: "mail2.two.test",
    dkimSelector: "ems1",
    dkimPublicKey: null,
  },
  {
    number: 1,
    domain: "one.test",
    ip: "192.0.2.30",
    hostname: "mail1.one.test",
    dkimSelector: "ems1",
    dkimPublicKey: KEY,
  },
];

describe("buildRecords", () => {
  const built = buildRecords(pairs, config);

  it("matches the golden zone file", async () => {
    await expect(toZoneFile(built.records)).toMatchFileSnapshot("__golden__/zone.txt");
  });

  it("aligns SPF on the return path and EHLO name with the pair IP", () => {
    const txt = (name: string) =>
      built.records.filter((r) => r.type === "TXT" && r.name === name).map((r) => r.content);
    expect(txt("bounce.one.test")).toEqual(["v=spf1 ip4:192.0.2.30 -all"]);
    expect(txt("mail1.one.test")).toEqual(["v=spf1 ip4:192.0.2.30 -all"]);
    expect(txt("one.test")).toEqual(["v=spf1 ip4:192.0.2.30 include:_spf.mx.cloudflare.net -all"]);
    expect(txt("_dmarc.one.test")).toEqual(["v=DMARC1; p=none; rua=mailto:dmarc@app-domain.test"]);
    expect(txt("one.test._report._dmarc.app-domain.test")).toEqual(["v=DMARC1"]);
    expect(txt("ems1._domainkey.one.test")).toEqual([dkimTxt(KEY)]);
  });

  it("points bounce MX and tracking at the app server", () => {
    expect(built.records).toContainEqual(
      expect.objectContaining({
        type: "MX",
        name: "bounce.one.test",
        content: "mx.app-domain.test",
      }),
    );
    expect(built.records).toContainEqual(
      expect.objectContaining({ type: "A", name: "track.one.test", content: "192.0.2.39" }),
    );
    expect(built.records).toContainEqual(
      expect.objectContaining({ type: "A", name: "mx.app-domain.test", content: "192.0.2.39" }),
    );
  });

  it("lists PTR targets in pair order and domains without a DKIM key", () => {
    expect(built.ptr).toEqual([
      { ip: "192.0.2.30", hostname: "mail1.one.test", pairNumber: 1 },
      { ip: "192.0.2.31", hostname: "mail2.two.test", pairNumber: 2 },
    ]);
    expect(built.missingDkim).toEqual(["two.test"]);
  });

  it("splits long TXT values into 255-byte strings in the zone file", () => {
    const line = toZoneFile(built.records)
      .split("\n")
      .find((l) => l.startsWith("ems1._domainkey.one.test."));
    expect(line?.match(/"[^"]*"/g)?.every((chunk) => chunk.length - 2 <= 255)).toBe(true);
    expect(line?.match(/"[^"]*"/g)?.length).toBe(2);
  });

  it("uses track.<domain> when TRACKING_BASE_URL has no placeholder", () => {
    expect(trackingHostFrom("http://localhost:3000")("one.test")).toBe("track.one.test");
  });
});

/** A fake resolver that answers exactly the generated records (minus `drop`). */
function fakeDns(
  records = buildRecords(pairs, config),
  drop: (name: string, type: string) => boolean = () => false,
): DnsLookup {
  const of = (type: string, name: string) =>
    records.records.filter((r) => r.type === type && r.name === name && !drop(name, type));
  const nx = () => Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  return {
    resolve4: async (name) => {
      const found = of("A", name).map((r) => r.content);
      if (!found.length) throw nx();
      return found;
    },
    resolveTxt: async (name) => {
      const found = of("TXT", name).map((r) => r.content.match(/.{1,255}/g) ?? []);
      if (!found.length) throw nx();
      return found;
    },
    resolveMx: async (name) =>
      of("MX", name).map((r) => ({ exchange: r.content, priority: r.priority ?? 10 })),
    reverse: async (ip) => {
      if (drop(ip, "PTR")) throw nx();
      return records.ptr.filter((p) => p.ip === ip).map((p) => p.hostname);
    },
  };
}

describe("verifyRecords", () => {
  const built = buildRecords(pairs, config);
  const domains = ["one.test", "two.test"];

  it("passes when everything resolves", async () => {
    const results = await verifyRecords(built.records, built.ptr, fakeDns(), domains);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(domainsPassing(results, domains)).toEqual(domains);
  });

  it("fails only the domain whose PTR or SPF is missing", async () => {
    const dns = fakeDns(
      built,
      (name, type) =>
        (name === "192.0.2.31" && type === "PTR") || (name === "bounce.one.test" && type === "TXT"),
    );
    const results = await verifyRecords(built.records, built.ptr, dns, domains);
    expect(results.filter((r) => !r.ok).map((r) => r.check)).toEqual([
      expect.stringContaining("TXT bounce.one.test"),
      expect.stringContaining("PTR 192.0.2.31"),
    ]);
    expect(domainsPassing(results, domains)).toEqual([]);
  });

  it("can ignore a missing PTR (test sends), but never other failures", async () => {
    const dns = fakeDns(
      built,
      (name, type) =>
        (name === "192.0.2.30" && type === "PTR") ||
        (name === "192.0.2.31" && type === "PTR") ||
        (name === "bounce.two.test" && type === "TXT"),
    );
    const results = await verifyRecords(built.records, built.ptr, dns, domains);
    expect(domainsPassing(results, domains)).toEqual([]);
    expect(domainsPassing(results, domains, { ignorePtr: true })).toEqual(["one.test"]);
  });

  it("flags two SPF records at one name", async () => {
    const dns = fakeDns();
    const original = dns.resolveTxt;
    dns.resolveTxt = async (name) =>
      name === "one.test"
        ? [["v=spf1 ip4:192.0.2.30 include:_spf.mx.cloudflare.net -all"], ["v=spf1 -all"]]
        : original(name);
    const results = await verifyRecords(built.records, built.ptr, dns, domains);
    expect(results.find((r) => r.check.startsWith("TXT one.test "))?.detail).toContain(
      "2 SPF records",
    );
  });
});

describe("Cloudflare sync", () => {
  const built = buildRecords([pairs[1] as DnsPairInput], config);
  const zoneRecords = built.records.filter((r) => r.zone === "one.test" && r.managedBy === "ems");
  const cf = (over: Partial<CfRecord>): CfRecord => ({
    id: "x",
    type: "TXT",
    name: "one.test",
    content: "",
    comment: null,
    ...over,
  });

  it("creates what is missing, keeps what matches, updates only its own records", () => {
    const items = diffZone("one.test", zoneRecords, [
      cf({ id: "a", type: "A", name: "mail1.one.test", content: "192.0.2.30" }),
      cf({
        id: "b",
        type: "TXT",
        name: "_dmarc.one.test",
        content: '"v=DMARC1; p=reject"',
        comment: EMS_COMMENT,
      }),
      cf({ id: "c", type: "TXT", name: "one.test", content: '"google-site-verification=abc"' }),
    ]);
    const byName = (name: string, type: string) =>
      items.find((i) => i.record.name === name && i.record.type === type);
    expect(byName("mail1.one.test", "A")?.action).toBe("unchanged");
    expect(byName("_dmarc.one.test", "TXT")).toMatchObject({ action: "update", existingId: "b" });
    expect(byName("one.test", "TXT")?.action).toBe("create"); // a verification token is not a clash
    expect(byName("bounce.one.test", "MX")?.action).toBe("create");
  });

  it("never overwrites records it did not create", () => {
    const items = diffZone("one.test", zoneRecords, [
      cf({ type: "TXT", name: "one.test", content: "v=spf1 include:other -all" }),
      cf({ type: "MX", name: "bounce.one.test", content: "mx.elsewhere.test" }),
      cf({ type: "CNAME", name: "track.one.test", content: "other.test" }),
    ]);
    const conflicts = items
      .filter((i) => i.action === "conflict")
      .map((i) => `${i.record.type} ${i.record.name}`);
    expect(conflicts).toEqual(["MX bounce.one.test", "TXT one.test", "A track.one.test"]);
  });

  it("treats chunked, quoted TXT content as equal", () => {
    const dkim = zoneRecords.find((r) =>
      r.name.startsWith("ems1._domainkey"),
    ) as (typeof zoneRecords)[number];
    const chunked = (dkim.content.match(/.{1,255}/g) ?? []).map((c) => `"${c}"`).join(" ");
    expect(
      diffZone("one.test", [dkim], [cf({ name: dkim.name, content: chunked })])[0]?.action,
    ).toBe("unchanged");
  });

  it("plans and applies against the API, skipping zones not on Cloudflare", async () => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const json = (result: unknown) =>
      new Response(
        JSON.stringify({
          success: true,
          errors: [],
          result,
          result_info: { page: 1, total_pages: 1 },
        }),
        { status: 200 },
      );
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? "GET",
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.includes("/zones?name=one.test"))
        return json([{ id: "z1", name: "one.test", status: "active" }]);
      if (url.includes("/zones?name=")) return json([]);
      if (url.includes("/dns_records?")) return json([]);
      return json({ id: "new", type: "A", name: "n", content: "c" });
    });
    const client = new CloudflareClient("token", fetchMock);
    const items = await planCloudflareSync(client, built.records);
    expect(
      items.filter((i) => i.zone === "app-domain.test").every((i) => i.action === "no-zone"),
    ).toBe(true);
    const done = await applyCloudflareSync(client, items);
    expect(done).toEqual({ created: zoneRecords.length, updated: 0 });

    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(zoneRecords.length);
    expect(posts.every((p) => (p.body as { comment: string }).comment === EMS_COMMENT)).toBe(true);
    expect(posts.find((p) => (p.body as { type: string }).type === "A")?.body).toMatchObject({
      proxied: false,
    });
    expect(calls.every((c) => c.method !== "DELETE")).toBe(true);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: "Bearer token" });
  });

  it("surfaces API errors without leaking the token", async () => {
    const client = new CloudflareClient(
      "secret-token",
      async () =>
        new Response(
          JSON.stringify({
            success: false,
            errors: [{ code: 10000, message: "Authentication error" }],
            result: null,
          }),
          { status: 403 },
        ),
    );
    await expect(client.zone("one.test")).rejects.toThrow(/10000 Authentication error/);
    await expect(client.zone("one.test")).rejects.not.toThrow(/secret-token/);
  });
});
