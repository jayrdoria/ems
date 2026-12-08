import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createCampaignFixture, insertEvents } from "../../../tests/fixtures/db";
import { rollupDay } from "@/server/jobs/rollup";
import { addUtcDays, utcDayStart } from "@/server/time";
import { getCampaignSummary } from "./campaign-summary";

afterAll(async () => {
  await prisma.$disconnect();
});

describe("getCampaignSummary", () => {
  it("adds rolled-up past days to today's raw events and reads uniques from messages", async () => {
    const f = await createCampaignFixture(prisma, { recipients: 4 });
    const today = utcDayStart(new Date());
    const yesterday = addUtcDays(today, -1);

    await insertEvents(prisma, f, [
      { type: "INJECTED", at: yesterday, messageIndex: 0 },
      { type: "INJECTED", at: yesterday, messageIndex: 1 },
      { type: "DELIVERED", at: yesterday, messageIndex: 0 },
      { type: "BOUNCE_HARD", at: yesterday, messageIndex: 1 },
      { type: "OPEN", at: yesterday, messageIndex: 0 },
      { type: "OPEN", at: yesterday, messageIndex: 0, machine: true },
    ]);
    await rollupDay(prisma, yesterday);
    // Today's events are not rolled up yet; they must still be counted.
    await insertEvents(prisma, f, [
      { type: "INJECTED", at: today, messageIndex: 2 },
      { type: "DELIVERED", at: today, messageIndex: 2 },
      { type: "OPEN", at: today, messageIndex: 2 },
      { type: "CLICK", at: today, messageIndex: 2 },
      { type: "COMPLAINT", at: today, messageIndex: 2 },
    ]);
    const [m0, m1, m2] = f.messages;
    if (!m0 || !m1 || !m2) throw new Error("fixture");
    await prisma.message.update({ where: { id: m0.id }, data: { firstOpenedAt: yesterday } });
    await prisma.message.update({
      where: { id: m1.id },
      data: { status: "BOUNCED_HARD" },
    });
    await prisma.message.update({
      where: { id: m2.id },
      data: { firstOpenedAt: today, firstClickedAt: today },
    });

    const s = await getCampaignSummary(prisma, f.campaign.id);

    expect(s.recipients).toBe(4);
    expect(s.byStatus.DELIVERED).toBe(3);
    expect(s.byStatus.BOUNCED_HARD).toBe(1);
    expect(s).toMatchObject({
      injected: 3,
      delivered: 2,
      bounceHard: 1,
      opens: 3,
      machineOpens: 1,
      clicks: 1,
      complaints: 1,
      uniqueOpens: 2,
      uniqueClicks: 1,
    });
    expect(s.rates.uniqueOpen).toBe(1);
    expect(s.rates.complaint).toBe(0.5);
    expect(s.rates.hardBounce).toBeCloseTo(1 / 3);
  });

  it("returns zeros for a campaign without messages", async () => {
    const s = await getCampaignSummary(prisma, "00000000-0000-7000-8000-000000000000");
    expect(s.recipients).toBe(0);
    expect(s.rates.uniqueOpen).toBe(0);
  });
});
