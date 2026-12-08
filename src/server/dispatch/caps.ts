import type { PairStatus } from "@prisma/client";
import { utcDayStart } from "@/server/time";

/** Pure warmup/cap rules (EMS-PLAN §3.4, ADR-0005). */
export interface WarmupStageLite {
  dayFrom: number;
  dayTo: number | null;
  dailyCap: number;
}

export interface PairCapInput {
  status: PairStatus;
  warmupStartedOn: Date | null;
  /** Stored warmup day (advanced by the health job); falls back to days since warmupStartedOn. */
  warmupDay?: number | null;
  capOverride: number | null;
  stages: readonly WarmupStageLite[];
}

/** Day 1 is the warmup start date (UTC). Null before warmup starts. */
export function warmupDay(startedOn: Date | null, today: Date): number | null {
  if (!startedOn) return null;
  const days = Math.floor(
    (utcDayStart(today).getTime() - utcDayStart(startedOn).getTime()) / 86_400_000,
  );
  return days < 0 ? null : days + 1;
}

export function stageCap(stages: readonly WarmupStageLite[], day: number): number {
  const stage = stages.find((s) => day >= s.dayFrom && (s.dayTo === null || day <= s.dayTo));
  return stage?.dailyCap ?? 0;
}

/**
 * Daily cap for a pair: 0 unless ACTIVE; the warmup stage cap for today's warmup day;
 * a manual `capOverride` can only lower it (or set it when there is no plan).
 */
export function pairDailyCap(pair: PairCapInput, today: Date): number {
  if (pair.status !== "ACTIVE") return 0;
  if (pair.stages.length === 0) return Math.max(0, pair.capOverride ?? 0);
  if (!pair.warmupStartedOn) return 0;
  const day = pair.warmupDay ?? warmupDay(pair.warmupStartedOn, today);
  if (day === null) return 0;
  const cap = stageCap(pair.stages, day);
  return pair.capOverride === null ? cap : Math.max(0, Math.min(cap, pair.capOverride));
}
