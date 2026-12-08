import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { rollupDay } from "@/server/jobs/rollup";
import { pairAction } from "@/server/pairs/service";
import { statsByScope } from "@/server/stats/scope-stats";
import { addUtcDays, formatUtcDay, utcDayStart } from "@/server/time";
import { createCampaignFixture, insertEvents } from "../../../tests/fixtures/db";
import { runHealthSnapshot } from "./snapshot";

const today = utcDayStart(new Date());
const yesterday = addUtcDays(today, -1);
const deps = () => ({ db: prisma, redis: redis(), mta: null });

afterAll(async () => {
  await prisma.$disconnect();
  redis().disconnect();
});

async function warmingPair(stats: {
  injected: number;
  delivered: number;
  complaints?: number;
  bounceHard?: number;
}) {
  const f = await createCampaignFixture(prisma, { recipients: 1 });
  const plan = await prisma.warmupPlan.create({
    data: {
      name: `plan ${randomUUID()}`,
      stages: {
        create: [
          { dayFrom: 1, dayTo: 2, dailyCap: 100 },
          { dayFrom: 3, dayTo: 5, dailyCap: 200 },
          { dayFrom: 6, dayTo: null, dailyCap: 400 },
        ],
      },
    },
  });
  await prisma.sendingPair.update({
    where: { id: f.pair.id },
    data: { warmupPlanId: plan.id, warmupStartedOn: addUtcDays(today, -4), warmupDay: 4 },
  });
  await prisma.dailyStat.create({
    data: {
      scope: "PAIR",
      scopeId: f.pair.id,
      day: yesterday,
      injected: stats.injected,
      delivered: stats.delivered,
      complaints: stats.complaints ?? 0,
      bounceHard: stats.bounceHard ?? 0,
    },
  });
  return f;
}

describe("stats from rollups", () => {
  it("match the raw event counts", async () => {
    const f = await createCampaignFixture(prisma, { recipients: 3 });
    const [m0, m1, m2] = f.messages;
    if (!m0 || !m1 || !m2) throw new Error("fixture");
    const at = (d: Date, h: number) => new Date(d.getTime() + h * 3_600_000);
    await insertEvents(prisma, f, [
      { type: "INJECTED", at: at(yesterday, 1), messageIndex: 0 },
      { type: "INJECTED", at: at(yesterday, 1), messageIndex: 1 },
      { type: "DELIVERED", at: at(yesterday, 2), messageIndex: 0 },
      { type: "BOUNCE_HARD", at: at(yesterday, 2), messageIndex: 1 },
      { type: "INJECTED", at: at(today, 1), messageIndex: 2 },
      { type: "DELIVERED", at: at(today, 1), messageIndex: 2 },
      { type: "OPEN", at: at(today, 2), messageIndex: 2 },
      { type: "OPEN", at: at(today, 2), messageIndex: 0, machine: true },
      { type: "CLICK", at: at(today, 3), messageIndex: 2 },
    ]);
    await rollupDay(prisma, yesterday);
    await rollupDay(prisma, today);

    const raw = await prisma.event.groupBy({
      by: ["type"],
      where: { pairId: f.pair.id },
      _count: true,
    });
    const rawCount = (t: string) => raw.find((r) => r.type === t)?._count ?? 0;
    const { byScope } = await statsByScope(prisma, "PAIR", yesterday, today);
    const totals = byScope.get(f.pair.id);
    expect(totals).toMatchObject({
      injected: rawCount("INJECTED"),
      delivered: rawCount("DELIVERED"),
      bounceHard: rawCount("BOUNCE_HARD"),
      opens: rawCount("OPEN"),
      machineOpens: 1,
      clicks: rawCount("CLICK"),
    });
    expect(totals?.injected).toBe(3);
  });
});

describe("runHealthSnapshot (warmup gates)", () => {
  it("advances a healthy pair once, and is idempotent for the same day", async () => {
    const f = await warmingPair({ injected: 200, delivered: 198 });
    const day = formatUtcDay(yesterday);
    const first = await runHealthSnapshot(deps(), day);
    expect(first.find((r) => r.pairId === f.pair.id)).toMatchObject({
      decision: "ADVANCE",
      nextWarmupDay: 5,
    });
    await runHealthSnapshot(deps(), day);
    expect(
      (await prisma.sendingPair.findUniqueOrThrow({ where: { id: f.pair.id } })).warmupDay,
    ).toBe(5);
    const snapshot = await prisma.domainHealthSnapshot.findUniqueOrThrow({
      where: { pairId_day: { pairId: f.pair.id, day: yesterday } },
    });
    expect(snapshot).toMatchObject({ decision: "ADVANCE", sent: 200, dailyCap: 200, warmupDay: 4 });
  });

  it("steps a pair with complaints back to the previous stage", async () => {
    const f = await warmingPair({ injected: 200, delivered: 1_000, complaints: 2 }); // 0.2%
    const results = await runHealthSnapshot(deps(), formatUtcDay(yesterday));
    expect(results.find((r) => r.pairId === f.pair.id)).toMatchObject({
      decision: "STEP_BACK",
      nextWarmupDay: 1,
    });
    expect(
      await prisma.auditLog.count({ where: { action: "warmup.step_back", entityId: f.pair.id } }),
    ).toBe(1);
  });

  it("pauses a pair above 0.3% complaints", async () => {
    const f = await warmingPair({ injected: 200, delivered: 1_000, complaints: 4 });
    await runHealthSnapshot(deps(), formatUtcDay(yesterday));
    const pair = await prisma.sendingPair.findUniqueOrThrow({ where: { id: f.pair.id } });
    expect(pair.status).toBe("PAUSED");
    expect(pair.pausedReason).toMatch(/warmup gate: complaints/);
  });
});

describe("pair actions", () => {
  const admin = async () => {
    const u = await prisma.user.create({
      data: { email: `pa-${randomUUID().slice(0, 8)}@company.test`, role: "ADMIN" },
    });
    return { user: { id: u.id, email: u.email, name: null, role: "ADMIN" as const }, ip: "t" };
  };
  const unreachableMta = {
    url: "http://127.0.0.1:1",
    user: "x",
    password: "x".repeat(16),
    timeoutMs: 200,
  };

  it("activate requires a plan and a ready domain, then starts warmup at day 1", async () => {
    const f = await createCampaignFixture(prisma, { recipients: 0 });
    await prisma.sendingPair.update({ where: { id: f.pair.id }, data: { status: "DRAFT" } });
    const actor = await admin();
    const d = { db: prisma, redis: redis(), mta: unreachableMta };
    await expect(pairAction(d, actor, f.pair.id, "activate")).rejects.toMatchObject({
      status: 400,
    });
    const plan = await prisma.warmupPlan.create({ data: { name: `p ${randomUUID()}` } });
    await prisma.sendingPair.update({ where: { id: f.pair.id }, data: { warmupPlanId: plan.id } });
    await expect(pairAction(d, actor, f.pair.id, "activate")).rejects.toMatchObject({
      status: 400,
    }); // domain not ready
    await prisma.sendingDomain.updateMany({
      where: { pair: { id: f.pair.id } },
      data: { status: "ACTIVE" },
    });
    const active = await pairAction(d, actor, f.pair.id, "activate");
    expect(active).toMatchObject({ status: "ACTIVE", warmupDay: 1 });
    expect(active.warmupStartedOn?.toISOString()).toBe(today.toISOString());
  });

  it("pause and resume (audited), even when the MTA cannot be reached", async () => {
    const f = await createCampaignFixture(prisma, { recipients: 0 });
    const actor = await admin();
    const d = { db: prisma, redis: redis(), mta: unreachableMta };
    expect((await pairAction(d, actor, f.pair.id, "pause", "blocklist check")).status).toBe(
      "PAUSED",
    );
    await expect(pairAction(d, actor, f.pair.id, "pause")).rejects.toMatchObject({ status: 409 });
    expect((await pairAction(d, actor, f.pair.id, "resume")).status).toBe("ACTIVE");
    expect(
      await prisma.auditLog.count({
        where: { entityId: f.pair.id, action: { in: ["pair.pause", "pair.resume"] } },
      }),
    ).toBe(2);
  });
});
