import type { HealthDecision } from "@prisma/client";
import type { WarmupStageLite } from "@/server/dispatch/caps";

/**
 * Daily warmup gates (EMS-PLAN §3.4): "advance only if complaint rate under 0.1%, hard bounce
 * rate under about 2%, no large deferral spikes, no blocklist listings. Otherwise hold or step back."
 */
export const GATES = {
  /** Above this a pair is paused outright (Gmail/Yahoo hard limit is 0.3%). */
  pauseComplaintRate: 0.003,
  /** Complaints at or above 0.1% (but below the pause line) → step back. */
  maxComplaintRate: 0.001,
  maxHardBounceRate: 0.02,
  /** Deferral spike: hold above 10%, step back above 20%. */
  holdDeferralRate: 0.1,
  stepBackDeferralRate: 0.2,
  /** A day that used less than half its cap says too little to justify a bigger cap. */
  minCapUsage: 0.5,
} as const;

export interface DayMetrics {
  sent: number;
  delivered: number;
  bounceHard: number;
  bounceSoft: number;
  deferred: number;
  complaints: number;
  dailyCap: number;
  blocklisted: boolean | null;
}

export interface Rates {
  complaintRate: number;
  hardBounceRate: number;
  deferralRate: number;
}

const ratio = (a: number, b: number) => (b > 0 ? a / b : 0);

export function rates(m: DayMetrics): Rates {
  return {
    complaintRate: ratio(m.complaints, m.delivered),
    hardBounceRate: ratio(m.bounceHard, m.delivered + m.bounceHard + m.bounceSoft),
    deferralRate: ratio(m.deferred, m.sent),
  };
}

export function warmupDecision(m: DayMetrics): { decision: HealthDecision; reason: string } {
  const r = rates(m);
  const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
  if (m.blocklisted) return { decision: "PAUSE", reason: "listed on a blocklist" };
  if (r.complaintRate > GATES.pauseComplaintRate) {
    return { decision: "PAUSE", reason: `complaints ${pct(r.complaintRate)} above 0.3%` };
  }
  if (r.complaintRate >= GATES.maxComplaintRate) {
    return { decision: "STEP_BACK", reason: `complaints ${pct(r.complaintRate)} at or above 0.1%` };
  }
  if (r.hardBounceRate > GATES.maxHardBounceRate) {
    return { decision: "STEP_BACK", reason: `hard bounces ${pct(r.hardBounceRate)} above 2%` };
  }
  if (r.deferralRate > GATES.stepBackDeferralRate) {
    return { decision: "STEP_BACK", reason: `deferrals ${pct(r.deferralRate)} above 20%` };
  }
  if (r.deferralRate > GATES.holdDeferralRate) {
    return { decision: "HOLD", reason: `deferrals ${pct(r.deferralRate)} above 10%` };
  }
  if (m.dailyCap > 0 && m.sent < m.dailyCap * GATES.minCapUsage) {
    return {
      decision: "HOLD",
      reason: `only ${m.sent} of ${m.dailyCap} sent: not enough volume to judge`,
    };
  }
  return { decision: "ADVANCE", reason: "all gates passed" };
}

/** Next warmup day: advance one day, hold, or go back to the start of the previous stage. */
export function nextWarmupDay(
  stages: readonly WarmupStageLite[],
  day: number,
  decision: HealthDecision,
): number {
  if (decision === "ADVANCE") return day + 1;
  if (decision !== "STEP_BACK") return day;
  const sorted = [...stages].sort((a, b) => a.dayFrom - b.dayFrom);
  const index = sorted.findIndex((s) => day >= s.dayFrom && (s.dayTo === null || day <= s.dayTo));
  const previous = index > 0 ? sorted[index - 1] : undefined;
  return previous ? previous.dayFrom : Math.max(1, day - 1);
}
