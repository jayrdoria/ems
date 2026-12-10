import type { PauseKind, PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { logger } from "@/lib/logger";
import { audit } from "@/server/audit";
import { notify, type Alerter } from "@/server/alerts/alerts";
import { cancelMtaSuspension, suspendInMta, type MtaConfig } from "@/server/mta/client";

/**
 * Live per-pair health for the current UTC day (EMS-PLAN §14), in Redis hashes:
 *   ems:health:{day}:{pairId}  delivered | bounce_hard | bounce_soft | complaint | deferred
 * The events worker increments them; after each batch the touched pairs are evaluated and a
 * pair above a threshold is paused automatically (dispatch stops + KumoMTA suspends it).
 */
export const HEALTH_FIELDS = [
  "delivered",
  "bounce_hard",
  "bounce_soft",
  "complaint",
  "deferred",
] as const;
export type HealthField = (typeof HEALTH_FIELDS)[number];

export const THRESHOLDS = {
  /** Pause above 0.2% complaints (Gmail/Yahoo hard limit is 0.3%). */
  complaintRate: 0.002,
  /** Pause above ~2% hard bounces ("pause and clean the list"). */
  hardBounceRate: 0.02,
  /** Do not judge a pair on tiny samples (day-1 warmup is 200 messages). */
  minSample: 200,
} as const;

export const healthKey = (day: string, pairId: string) => `ems:health:${day}:${pairId}`;

export type HealthCounts = Record<HealthField, number>;

export async function incrementHealth(
  redis: Redis,
  day: string,
  increments: Map<string, Partial<HealthCounts>>,
): Promise<void> {
  if (!increments.size) return;
  const multi = redis.multi();
  for (const [pairId, counts] of increments) {
    for (const [field, n] of Object.entries(counts))
      if (n) multi.hincrby(healthKey(day, pairId), field, n);
    multi.expire(healthKey(day, pairId), 3 * 86_400);
  }
  await multi.exec();
}

export async function readHealth(redis: Redis, day: string, pairId: string): Promise<HealthCounts> {
  const raw = await redis.hgetall(healthKey(day, pairId));
  return Object.fromEntries(HEALTH_FIELDS.map((f) => [f, Number(raw[f] ?? 0)])) as HealthCounts;
}

/** Returns why the pair must be paused, or null. Pure. */
export function healthVerdict(c: HealthCounts): string | null {
  if (c.delivered >= THRESHOLDS.minSample && c.complaint / c.delivered > THRESHOLDS.complaintRate) {
    return `complaint rate ${((c.complaint / c.delivered) * 100).toFixed(2)}% > ${THRESHOLDS.complaintRate * 100}%`;
  }
  const attempted = c.delivered + c.bounce_hard + c.bounce_soft;
  if (attempted >= THRESHOLDS.minSample && c.bounce_hard / attempted > THRESHOLDS.hardBounceRate) {
    return `hard bounce rate ${((c.bounce_hard / attempted) * 100).toFixed(2)}% > ${THRESHOLDS.hardBounceRate * 100}%`;
  }
  return null;
}

/** ACTIVE → PAUSED with a reason; also suspends the pair (tenant) in KumoMTA. Idempotent. */
export const pairSuspensionKey = (pairId: string) => `ems:mta-suspend:tenant:${pairId}`;

export async function pausePair(
  deps: { db: PrismaClient; mta: MtaConfig | null; redis?: Redis; alert?: Alerter },
  pairId: string,
  reason: string,
  kind: Exclude<PauseKind, "MANUAL"> = "REPUTATION",
): Promise<boolean> {
  const updated = await deps.db.sendingPair.updateMany({
    where: { id: pairId, status: "ACTIVE" },
    data: {
      status: "PAUSED",
      pausedReason: `auto: ${reason}`,
      pausedAt: new Date(),
      pauseKind: kind,
    },
  });
  if (!updated.count) return false;
  const pair = await deps.db.sendingPair.findUniqueOrThrow({ where: { id: pairId } });
  await audit(deps.db, {
    action: "pair.auto_pause",
    entityType: "sending_pair",
    entityId: pairId,
    metadata: { reason, number: pair.number, kind },
  });
  logger.warn("sending pair paused automatically", { pairId, number: pair.number, reason, kind });
  await (deps.alert ?? notify)({
    key: `pair-paused:${pairId}:${Date.now()}`, // one email per pause event
    severity: "critical",
    subject: `Pair ${pair.number} (${pair.hostname}) paused: ${reason}`,
    body:
      kind === "UNREACHABLE"
        ? `Pair ${pair.number} stopped answering. Its new recipients go to the other pairs; mail already queued waits in KumoMTA.
EMS resumes it by itself once its server has answered for 10 minutes.
Runbook: docs/runbooks/proxy-unreachable.md`
        : `Pair ${pair.number} was paused automatically: ${reason}.
It stays paused until an admin resumes it (Admin → Pairs).
Runbooks: docs/runbooks/complaint-spike.md, docs/runbooks/blocklist-hit.md`,
  });
  if (deps.mta) {
    try {
      const id = await suspendInMta(
        deps.mta,
        { tenant: `pair-${pair.number}` },
        `auto-pause: ${reason}`,
        "720h",
      );
      await deps.redis?.set(pairSuspensionKey(pairId), id, "EX", 31 * 86_400);
    } catch (err) {
      logger.error("could not suspend paused pair in MTA (dispatch to it has stopped)", {
        pairId,
        err,
      });
    }
  }
  return true;
}

/** Lifts the KumoMTA suspension stored for a pair, if any. Never throws. */
export async function liftPairSuspension(
  deps: { redis: Redis; mta: MtaConfig | null },
  pairId: string,
): Promise<void> {
  const id = await deps.redis.get(pairSuspensionKey(pairId));
  if (!id || !deps.mta) return;
  try {
    await cancelMtaSuspension(deps.mta, id);
    await deps.redis.del(pairSuspensionKey(pairId));
  } catch (err) {
    logger.error("could not lift MTA suspension for pair", { pairId, err });
  }
}
