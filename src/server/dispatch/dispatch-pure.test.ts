import { describe, expect, it } from "vitest";
import { assertTransition, canTransition, resumeTarget } from "@/server/campaigns/state";
import { parseUtcDay } from "@/server/time";
import { pairDailyCap, stageCap, warmupDay } from "./caps";
import { assignPairs, pairPreference } from "./rendezvous";
import { hourBucket, isWithinSendWindow } from "./window";

const STAGES = [
  { dayFrom: 1, dayTo: 1, dailyCap: 200 },
  { dayFrom: 2, dayTo: 2, dailyCap: 400 },
  { dayFrom: 8, dayTo: 10, dailyCap: 8_000 },
  { dayFrom: 29, dayTo: null, dailyCap: 30_000 },
];
const today = parseUtcDay("2026-12-08");

describe("warmup caps", () => {
  it("counts the start date as day 1 (UTC)", () => {
    expect(warmupDay(parseUtcDay("2026-12-08"), new Date("2026-12-08T23:59:00Z"))).toBe(1);
    expect(warmupDay(parseUtcDay("2026-12-01"), today)).toBe(8);
    expect(warmupDay(parseUtcDay("2026-12-09"), today)).toBeNull();
    expect(warmupDay(null, today)).toBeNull();
  });

  it("finds the stage for a day, including open-ended stages and gaps", () => {
    expect(stageCap(STAGES, 1)).toBe(200);
    expect(stageCap(STAGES, 9)).toBe(8_000);
    expect(stageCap(STAGES, 120)).toBe(30_000);
    expect(stageCap(STAGES, 5)).toBe(0); // gap in the plan → nothing, never "unlimited"
  });

  const pair = {
    status: "ACTIVE" as const,
    warmupStartedOn: parseUtcDay("2026-12-07"),
    capOverride: null,
    stages: STAGES,
  };

  it("uses the stage cap for an active pair", () => {
    expect(pairDailyCap(pair, today)).toBe(400);
  });

  it("is 0 for paused, draft or not-yet-started pairs", () => {
    expect(pairDailyCap({ ...pair, status: "PAUSED" }, today)).toBe(0);
    expect(pairDailyCap({ ...pair, status: "DRAFT" }, today)).toBe(0);
    expect(pairDailyCap({ ...pair, warmupStartedOn: null }, today)).toBe(0);
  });

  it("lets an override lower the cap but never raise it", () => {
    expect(pairDailyCap({ ...pair, capOverride: 100 }, today)).toBe(100);
    expect(pairDailyCap({ ...pair, capOverride: 5_000 }, today)).toBe(400);
    expect(pairDailyCap({ ...pair, stages: [], capOverride: 50 }, today)).toBe(50);
  });
});

describe("rendezvous assignment", () => {
  const pairs = ["p1", "p2", "p3", "p4"];

  it("is stable for a contact and independent of pair list order", () => {
    expect(pairPreference("contact-a", pairs)).toEqual(
      pairPreference("contact-a", [...pairs].reverse()),
    );
  });

  it("spreads contacts roughly evenly", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 4_000; i++) {
      const first = pairPreference(`c${i}`, pairs)[0] ?? "";
      counts.set(first, (counts.get(first) ?? 0) + 1);
    }
    for (const n of counts.values()) expect(n).toBeGreaterThan(850); // ~1000 each
  });

  it("moves only the contacts of a removed pair", () => {
    let moved = 0;
    for (let i = 0; i < 2_000; i++) {
      const before = pairPreference(`c${i}`, pairs)[0];
      const after = pairPreference(`c${i}`, pairs.slice(0, 3))[0];
      if (before !== after) moved++;
      if (before !== "p4") expect(after).toBe(before);
    }
    expect(moved).toBeLessThan(700); // ~1/4
  });

  it("never exceeds capacity and overflows to the next preference", () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, contactId: `c${i}` }));
    const result = assignPairs(
      items,
      new Map([
        ["p1", 10],
        ["p2", 30],
        ["p3", 0],
      ]),
    );
    expect(result.byPair.get("p1")?.length).toBe(10);
    expect(result.byPair.get("p2")?.length).toBe(30);
    expect(result.byPair.get("p3")).toBeUndefined();
    expect(result.unassigned).toHaveLength(60);
  });
});

describe("send window", () => {
  const at = (hhmm: string) => new Date(`2026-12-08T${hhmm}:00Z`);

  it("handles normal and overnight windows", () => {
    expect(isWithinSendWindow(9 * 60, 17 * 60, at("08:59"))).toBe(false);
    expect(isWithinSendWindow(9 * 60, 17 * 60, at("09:00"))).toBe(true);
    expect(isWithinSendWindow(9 * 60, 17 * 60, at("17:00"))).toBe(false);
    expect(isWithinSendWindow(22 * 60, 2 * 60, at("23:30"))).toBe(true);
    expect(isWithinSendWindow(22 * 60, 2 * 60, at("01:59"))).toBe(true);
    expect(isWithinSendWindow(22 * 60, 2 * 60, at("12:00"))).toBe(false);
    expect(isWithinSendWindow(null, null, at("03:00"))).toBe(true);
  });

  it("buckets by UTC hour", () => {
    expect(hourBucket(at("14:59"))).toBe("2026-12-08T14");
  });
});

describe("campaign state machine", () => {
  it("allows the documented transitions only", () => {
    expect(canTransition("DRAFT", "schedule")).toBe(true);
    expect(canTransition("SENDING", "edit")).toBe(false);
    expect(canTransition("COMPLETED", "cancel")).toBe(false);
    expect(canTransition("PAUSED", "resume")).toBe(true);
    expect(() => assertTransition("SENDING", "approve")).toThrow(/Cannot approve/);
  });

  it("resumes to sending only if the campaign had started", () => {
    expect(resumeTarget(null)).toBe("SCHEDULED");
    expect(resumeTarget(new Date())).toBe("SENDING");
  });
});
