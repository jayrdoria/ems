import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import type { Alert } from "@/server/alerts/alerts";
import { pausePair } from "@/server/events/health";
import { runHealthSnapshot } from "@/server/warmup/snapshot";
import { runBlocklistCheck } from "@/server/health/blocklist";
import { formatUtcDay, utcDayStart } from "@/server/time";
import { createCampaignFixture } from "../../../tests/fixtures/db";
import { probeKey, PROBE, runPairProbe, type ProbeOutcome } from "./probe";

afterAll(async () => {
  await prisma.$disconnect();
  redis().disconnect();
});

const minute = 60_000;

async function activePair() {
  const f = await createCampaignFixture(prisma, { recipients: 1 });
  await redis().del(probeKey(f.pair.id));
  return f.pair;
}

/** One probe round where only `pairId`'s answer is controlled; other pairs answer ok. */
function round(pairIp: string, ok: boolean, at: Date, alerts: Alert[]) {
  return runPairProbe({
    db: prisma,
    redis: redis(),
    mta: null,
    proxyAddress: "{ip}:5000",
    now: at,
    alert: async (a) => void alerts.push(a),
    probe: async (host): Promise<ProbeOutcome> =>
      host === pairIp && !ok ? { ok: false, detail: "ECONNREFUSED" } : { ok: true },
  });
}

describe("pair probe", () => {
  it("pauses after 3 failures, then resumes after 10 healthy minutes", async () => {
    const pair = await activePair();
    const ip = (await prisma.sendingIp.findUniqueOrThrow({ where: { id: pair.ipId } })).address;
    const alerts: Alert[] = [];
    const t0 = new Date("2026-12-10T10:00:00Z");

    for (let i = 0; i < PROBE.failuresToPause - 1; i++) {
      await round(ip, false, new Date(t0.getTime() + i * minute), alerts);
    }
    expect((await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } })).status).toBe(
      "ACTIVE",
    );

    await round(ip, false, new Date(t0.getTime() + 2 * minute), alerts);
    const paused = await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } });
    expect(paused).toMatchObject({ status: "PAUSED", pauseKind: "UNREACHABLE" });
    expect(paused.pausedReason).toContain("server unreachable");
    expect(alerts.map((a) => a.subject)).toEqual([expect.stringContaining("paused")]);

    const back = t0.getTime() + 3 * minute;
    await round(ip, true, new Date(back), alerts);
    await round(ip, true, new Date(back + 9 * minute), alerts);
    expect((await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } })).status).toBe(
      "PAUSED",
    );

    await round(ip, true, new Date(back + 10 * minute), alerts);
    const resumed = await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } });
    expect(resumed).toMatchObject({ status: "ACTIVE", pauseKind: null, pausedReason: null });
    expect(alerts.at(-1)?.subject).toContain("resumed");
    expect(
      await prisma.auditLog.count({ where: { entityId: pair.id, action: "pair.auto_resume" } }),
    ).toBe(1);
  });

  it("stops resuming a flapping pair after 3 automatic resumes in a day", async () => {
    const pair = await activePair();
    const ip = (await prisma.sendingIp.findUniqueOrThrow({ where: { id: pair.ipId } })).address;
    const alerts: Alert[] = [];
    let t = new Date("2026-12-11T01:00:00Z").getTime();
    const cycle = async () => {
      for (let i = 0; i < PROBE.failuresToPause; i++)
        await round(ip, false, new Date((t += minute)), alerts);
      await round(ip, true, new Date((t += minute)), alerts);
      await round(ip, true, new Date((t += PROBE.resumeAfterMs)), alerts);
    };
    for (let i = 0; i < PROBE.maxAutoResumesPerDay; i++) await cycle();
    expect((await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } })).status).toBe(
      "ACTIVE",
    );

    await cycle();
    expect((await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } })).status).toBe(
      "PAUSED",
    );
    expect(alerts.at(-1)?.subject).toContain("keeps dropping out");
  });

  it("never resumes a pair paused for its reputation or by an admin", async () => {
    const pair = await activePair();
    const ip = (await prisma.sendingIp.findUniqueOrThrow({ where: { id: pair.ipId } })).address;
    await pausePair(
      { db: prisma, mta: null, alert: async () => undefined },
      pair.id,
      "complaint rate 0.5% > 0.2%",
    );
    expect((await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } })).pauseKind).toBe(
      "REPUTATION",
    );

    const t = new Date("2026-12-12T01:00:00Z").getTime();
    await round(ip, true, new Date(t), []);
    await round(ip, true, new Date(t + 20 * minute), []);
    expect((await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } })).status).toBe(
      "PAUSED",
    );
  });
});

describe("blocklist check", () => {
  it("marks the day's snapshot and the warmup gate pauses the pair", async () => {
    const pair = await activePair();
    await prisma.sendingPair.update({
      where: { id: pair.id },
      data: { warmupStartedOn: utcDayStart(new Date()), warmupDay: 1 },
    });
    const domain = (await prisma.sendingDomain.findUniqueOrThrow({ where: { id: pair.domainId } }))
      .name;
    const alert = vi.fn(async () => undefined);
    const day = formatUtcDay(new Date("2026-12-09T00:00:00Z"));

    const results = await runBlocklistCheck(
      {
        db: prisma,
        alert,
        // Fixture IPs are IPv6 test addresses (IP lists are skipped): list the pair's domain.
        lookup: async (name) => (name === `${domain}.dbl.spamhaus.org` ? ["127.0.1.2"] : []),
      },
      day,
    );
    expect(results.find((r) => r.number === pair.number)?.listings).toEqual([
      "dbl.spamhaus.org (127.0.1.2)",
    ]);
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({ severity: "critical" }));

    const snapshot = await runHealthSnapshot({ db: prisma, mta: null }, day);
    expect(snapshot.find((s) => s.pairId === pair.id)).toMatchObject({ decision: "PAUSE" });
    expect((await prisma.sendingPair.findUniqueOrThrow({ where: { id: pair.id } })).pauseKind).toBe(
      "REPUTATION",
    );
  });
});
