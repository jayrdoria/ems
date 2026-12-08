import { describe, expect, it } from "vitest";
import { pairDailyCap } from "@/server/dispatch/caps";
import { parseUtcDay } from "@/server/time";
import { nextWarmupDay, warmupDecision, type DayMetrics } from "./gates";

const healthy: DayMetrics = {
  sent: 1_500,
  delivered: 1_480,
  bounceHard: 10,
  bounceSoft: 5,
  deferred: 20,
  complaints: 0,
  dailyCap: 1_500,
  blocklisted: null,
};

const STAGES = [
  { dayFrom: 1, dayTo: 1, dailyCap: 200 },
  { dayFrom: 2, dayTo: 2, dailyCap: 400 },
  { dayFrom: 3, dayTo: 3, dailyCap: 800 },
  { dayFrom: 8, dayTo: 10, dailyCap: 8_000 },
  { dayFrom: 11, dayTo: 14, dailyCap: 14_000 },
  { dayFrom: 29, dayTo: null, dailyCap: 30_000 },
];

describe("warmupDecision (EMS-PLAN §3.4)", () => {
  it("advances when every gate passes", () => {
    expect(warmupDecision(healthy).decision).toBe("ADVANCE");
  });

  it.each([
    ["blocklisted", { blocklisted: true }, "PAUSE"],
    ["complaints above 0.3%", { complaints: 5 }, "PAUSE"], // 5 / 1480 = 0.34%
    ["complaints at/above 0.1%", { complaints: 2 }, "STEP_BACK"], // 0.135%
    ["hard bounces above 2%", { bounceHard: 40 }, "STEP_BACK"], // 40 / 1525 = 2.6%
    ["deferrals above 20%", { deferred: 400 }, "STEP_BACK"],
    ["deferrals above 10%", { deferred: 200 }, "HOLD"],
    ["too little volume to judge", { sent: 600 }, "HOLD"],
  ] as const)("%s → %s", (_label, change, expected) => {
    expect(warmupDecision({ ...healthy, ...change }).decision).toBe(expected);
  });

  it("explains its decision", () => {
    expect(warmupDecision({ ...healthy, complaints: 2 }).reason).toMatch(
      /complaints 0\.14% at or above 0\.1%/,
    );
  });
});

describe("nextWarmupDay", () => {
  it("advances by one day or holds", () => {
    expect(nextWarmupDay(STAGES, 3, "ADVANCE")).toBe(4);
    expect(nextWarmupDay(STAGES, 3, "HOLD")).toBe(3);
    expect(nextWarmupDay(STAGES, 3, "PAUSE")).toBe(3);
  });

  it("steps back to the start of the previous stage", () => {
    expect(nextWarmupDay(STAGES, 12, "STEP_BACK")).toBe(8);
    expect(nextWarmupDay(STAGES, 9, "STEP_BACK")).toBe(3);
    expect(nextWarmupDay(STAGES, 40, "STEP_BACK")).toBe(11);
    expect(nextWarmupDay(STAGES, 1, "STEP_BACK")).toBe(1);
  });

  it("caps follow the stored warmup day, not the calendar", () => {
    const pair = {
      status: "ACTIVE" as const,
      warmupStartedOn: parseUtcDay("2026-11-01"), // calendar says day 38 on 2026-12-08
      capOverride: null,
      stages: STAGES,
    };
    const today = parseUtcDay("2026-12-08");
    expect(pairDailyCap(pair, today)).toBe(30_000);
    expect(pairDailyCap({ ...pair, warmupDay: 9 }, today)).toBe(8_000); // held back
  });
});
