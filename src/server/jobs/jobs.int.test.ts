import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createCampaignFixture, insertEvents } from "../../../tests/fixtures/db";
import { addUtcDays, addUtcMonths, formatUtcDay, parseUtcDay, utcDayStart } from "@/server/time";
import { eventPartitionExists, ensureEventPartitions } from "./event-partitions";
import { deleteExpiredMessages, dropExpiredEventPartitions } from "./retention";
import { getCampaignSummary } from "@/server/stats/campaign-summary";
import { RollupError, rollupDay } from "./rollup";

afterAll(async () => {
  await prisma.$disconnect();
});

const at = (day: Date, hour: number) => new Date(day.getTime() + hour * 3_600_000);

describe("rollupDay", () => {
  it("counts every scope, with uniques and machine/bot splits", async () => {
    const f = await createCampaignFixture(prisma);
    const day = utcDayStart(new Date());
    await insertEvents(prisma, f, [
      { type: "INJECTED", at: at(day, 0), messageIndex: 0 },
      { type: "INJECTED", at: at(day, 0), messageIndex: 1 },
      { type: "DELIVERED", at: at(day, 0), messageIndex: 0 },
      { type: "OPEN", at: at(day, 1), messageIndex: 0 },
      { type: "OPEN", at: at(day, 2), messageIndex: 0 },
      { type: "OPEN", at: at(day, 1), messageIndex: 1, machine: true },
      { type: "CLICK", at: at(day, 1), messageIndex: 0 },
      { type: "CLICK", at: at(day, 0), messageIndex: 1, machine: true },
      { type: "UNSUBSCRIBE", at: at(day, 3), messageIndex: 0 },
      // Next day: must not be counted.
      { type: "OPEN", at: addUtcDays(day, 1), messageIndex: 2 },
    ]);

    await rollupDay(prisma, day);
    const dayFilter = { day: new Date(formatUtcDay(day)) };

    for (const [scope, scopeId] of [
      ["CAMPAIGN", f.campaign.id],
      ["PAIR", f.pair.id],
      ["BRAND", f.brand.id],
    ] as const) {
      const row = await prisma.dailyStat.findUniqueOrThrow({
        where: { scope_scopeId_day: { scope, scopeId, ...dayFilter } },
      });
      expect(row).toMatchObject({
        injected: 2,
        delivered: 1,
        opens: 3,
        uniqueOpens: 1,
        machineOpens: 1,
        clicks: 2,
        uniqueClicks: 1,
        botClicks: 1,
        unsubscribes: 1,
      });
    }

    const global = await prisma.dailyStat.findUniqueOrThrow({
      where: { scope_scopeId_day: { scope: "GLOBAL", scopeId: "", ...dayFilter } },
    });
    expect(global.injected).toBeGreaterThanOrEqual(2);
  });

  it("is idempotent", async () => {
    const day = utcDayStart(new Date());
    const first = await rollupDay(prisma, day);
    const second = await rollupDay(prisma, day);
    expect(second).toBe(first);
  });

  it("writes a GLOBAL row even for a day without events", async () => {
    const empty = addUtcMonths(utcDayStart(new Date()), 1);
    await rollupDay(prisma, empty);
    const row = await prisma.dailyStat.findUnique({
      where: {
        scope_scopeId_day: { scope: "GLOBAL", scopeId: "", day: new Date(formatUtcDay(empty)) },
      },
    });
    expect(row?.injected).toBe(0);
  });

  it("refuses a day whose raw partition does not exist", async () => {
    await expect(rollupDay(prisma, parseUtcDay("2019-06-01"))).rejects.toBeInstanceOf(RollupError);
  });
});

describe("retention", () => {
  it("rolls up missing days, then drops expired partitions only", async () => {
    const oldDay = parseUtcDay("2025-01-15");
    await prisma.$queryRaw`SELECT ensure_event_partitions('2025-01-01'::date, '2025-01-01'::date)`;
    const f = await createCampaignFixture(prisma);
    await insertEvents(prisma, f, [{ type: "DELIVERED", at: at(oldDay, 5) }]);

    // cutoff = 2025-04-02 - 60 days = 2025-02-01 → only the January 2025 partition qualifies.
    const result = await dropExpiredEventPartitions(prisma, {
      now: parseUtcDay("2025-04-02"),
      retentionDays: 60,
    });

    expect(result.dropped).toEqual(["event_2025_01"]);
    expect(result.rolledUp).toEqual(["2025-01-15"]);
    expect(await eventPartitionExists(prisma, oldDay)).toBe(false);
    expect(await eventPartitionExists(prisma, new Date())).toBe(true);
    const kept = await prisma.dailyStat.findUniqueOrThrow({
      where: { scope_scopeId_day: { scope: "CAMPAIGN", scopeId: f.campaign.id, day: oldDay } },
    });
    expect(kept.delivered).toBe(1);
  });

  it("ensureEventPartitions keeps months ahead and is idempotent", async () => {
    await ensureEventPartitions(prisma, { monthsAhead: 3 });
    expect(await ensureEventPartitions(prisma, { monthsAhead: 3 })).toBe(0);
    expect(await eventPartitionExists(prisma, addUtcMonths(new Date(), 3))).toBe(true);
  });

  it("deletes only messages older than the retention window", async () => {
    const f = await createCampaignFixture(prisma, { recipients: 2 });
    const [old, recent] = f.messages;
    if (!old || !recent) throw new Error("fixture");
    await prisma.message.update({
      where: { id: old.id },
      data: { createdAt: parseUtcDay("2025-01-01") },
    });

    const deleted = await deleteExpiredMessages(prisma, {
      now: parseUtcDay("2026-12-08"),
      retentionMonths: 13,
      batchSize: 1,
    });

    expect(deleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.message.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.message.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });

  it("freezes a campaign's message numbers before its messages are deleted", async () => {
    const f = await createCampaignFixture(prisma, { recipients: 3 });
    const ids = f.messages.map((m) => m.id);
    await prisma.message.updateMany({
      where: { id: { in: ids } },
      data: { createdAt: parseUtcDay("2025-01-01"), status: "DELIVERED" },
    });
    await prisma.message.update({ where: { id: ids[0] }, data: { firstOpenedAt: new Date() } });
    const before = await getCampaignSummary(prisma, f.campaign.id);

    await deleteExpiredMessages(prisma, { now: parseUtcDay("2026-12-08"), retentionMonths: 6 });
    expect(await prisma.message.count({ where: { campaignId: f.campaign.id } })).toBe(0);

    const after = await getCampaignSummary(prisma, f.campaign.id);
    expect(after).toMatchObject({ recipients: 3, uniqueOpens: 1 });
    expect(after.byStatus.DELIVERED).toBe(3);
    expect(after).toEqual(before);
  });
});
