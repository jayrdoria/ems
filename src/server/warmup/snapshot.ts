import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { logger } from "@/lib/logger";
import { audit } from "@/server/audit";
import { pairDailyCap } from "@/server/dispatch/caps";
import { pausePair } from "@/server/events/health";
import type { MtaConfig } from "@/server/mta/client";
import { formatUtcDay, parseUtcDay } from "@/server/time";
import { nextWarmupDay, rates, warmupDecision } from "./gates";

export interface SnapshotResult {
  pairId: string;
  decision: string;
  reason: string;
  warmupDay: number | null;
  nextWarmupDay: number | null;
}

/**
 * Writes yesterday's DomainHealthSnapshot per pair (from the PAIR rollups) and applies the
 * warmup gates exactly once per pair and day: ADVANCE / HOLD / STEP_BACK the warmup day,
 * or PAUSE the pair. Run after the nightly rollup.
 */
export async function runHealthSnapshot(
  deps: { db: PrismaClient; redis?: Redis; mta: MtaConfig | null },
  dayString: string,
): Promise<SnapshotResult[]> {
  const { db } = deps;
  const day = parseUtcDay(dayString);
  const pairs = await db.sendingPair.findMany({
    where: { status: { in: ["ACTIVE", "PAUSED"] } },
    include: { warmupPlan: { include: { stages: true } } },
  });
  const results: SnapshotResult[] = [];

  for (const pair of pairs) {
    const existing = await db.domainHealthSnapshot.findUnique({
      where: { pairId_day: { pairId: pair.id, day } },
    });
    if (existing?.decision) continue; // already applied for this day

    const stat = await db.dailyStat.findUnique({
      where: { scope_scopeId_day: { scope: "PAIR", scopeId: pair.id, day } },
    });
    const stages = pair.warmupPlan?.stages ?? [];
    const dailyCap = pairDailyCap(
      {
        status: "ACTIVE",
        warmupStartedOn: pair.warmupStartedOn,
        warmupDay: pair.warmupDay,
        capOverride: pair.capOverride,
        stages,
      },
      day,
    );
    const metrics = {
      sent: stat?.injected ?? 0,
      delivered: stat?.delivered ?? 0,
      bounceHard: stat?.bounceHard ?? 0,
      bounceSoft: stat?.bounceSoft ?? 0,
      deferred: stat?.deferred ?? 0,
      complaints: stat?.complaints ?? 0,
      dailyCap,
      blocklisted: existing?.blocklisted ?? null,
    };
    const r = rates(metrics);
    // Paused pairs are recorded but not judged; their warmup day stays put.
    const { decision, reason } =
      pair.status === "ACTIVE" && pair.warmupDay !== null
        ? warmupDecision(metrics)
        : {
            decision: "HOLD" as const,
            reason: pair.status === "PAUSED" ? "pair is paused" : "warmup not started",
          };
    const next = pair.warmupDay === null ? null : nextWarmupDay(stages, pair.warmupDay, decision);

    await db.domainHealthSnapshot.upsert({
      where: { pairId_day: { pairId: pair.id, day } },
      update: {
        warmupDay: pair.warmupDay,
        dailyCap,
        sent: metrics.sent,
        delivered: metrics.delivered,
        bounceHard: metrics.bounceHard,
        bounceSoft: metrics.bounceSoft,
        deferred: metrics.deferred,
        complaints: metrics.complaints,
        bounceRate: r.hardBounceRate,
        complaintRate: r.complaintRate,
        deferralRate: r.deferralRate,
        decision,
      },
      create: {
        pairId: pair.id,
        day,
        warmupDay: pair.warmupDay,
        dailyCap,
        sent: metrics.sent,
        delivered: metrics.delivered,
        bounceHard: metrics.bounceHard,
        bounceSoft: metrics.bounceSoft,
        deferred: metrics.deferred,
        complaints: metrics.complaints,
        bounceRate: r.hardBounceRate,
        complaintRate: r.complaintRate,
        deferralRate: r.deferralRate,
        decision,
      },
    });

    if (decision === "PAUSE") {
      await pausePair(deps, pair.id, `warmup gate: ${reason}`);
    } else if (next !== null && next !== pair.warmupDay) {
      await db.sendingPair.update({ where: { id: pair.id }, data: { warmupDay: next } });
    }
    if (decision !== "ADVANCE") {
      await audit(db, {
        action: `warmup.${decision.toLowerCase()}`,
        entityType: "sending_pair",
        entityId: pair.id,
        metadata: { day: dayString, reason, warmupDay: pair.warmupDay, nextWarmupDay: next },
      });
    }
    results.push({
      pairId: pair.id,
      decision,
      reason,
      warmupDay: pair.warmupDay,
      nextWarmupDay: next,
    });
  }
  if (results.length) logger.info("health snapshot", { day: formatUtcDay(day), results });
  return results;
}
