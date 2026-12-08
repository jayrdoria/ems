import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { logger } from "@/lib/logger";
import { formatUtcDay } from "@/server/time";
import { ensureCounters, release, reserve, usage } from "./capacity";
import { pairDailyCap } from "./caps";
import { planCampaign } from "./plan";
import { assignPairs } from "./rendezvous";
import { isKillSwitchActive } from "./stop-flags";
import { hourBucket, isWithinSendWindow } from "./window";

export interface InjectJob {
  campaignId: string;
  pairId: string;
  /** UTC day of the capacity reservation (released against the same day). */
  day: string;
  messageIds: string[];
}

export interface DispatchDeps {
  db: PrismaClient;
  redis: Redis;
  enqueueInject: (jobs: InjectJob[]) => Promise<void>;
  now?: () => Date;
  globalDailyCap: number;
  /** Max messages dispatched per campaign per tick (bounds queue growth). */
  maxPerTick?: number;
  /** Messages per inject job. */
  chunkSize?: number;
}

export interface TickSummary {
  halted: boolean;
  started: string[];
  dispatched: number;
  completed: string[];
}

const throttleKey = (campaignId: string, bucket: string) => `ems:throttle:${campaignId}:${bucket}`;

/**
 * One dispatcher pass (run every few seconds, one at a time):
 * 1. start SCHEDULED campaigns that are due, 2. dispatch QUEUED messages of SENDING campaigns
 * within caps, window and throttle, 3. complete campaigns with nothing left to send.
 */
export async function runDispatchTick(deps: DispatchDeps): Promise<TickSummary> {
  const { db, redis } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const summary: TickSummary = { halted: false, started: [], dispatched: 0, completed: [] };

  if (await isKillSwitchActive(db, redis)) return { ...summary, halted: true };

  const due = await db.campaign.findMany({
    where: { status: "SCHEDULED", OR: [{ scheduledAt: null }, { scheduledAt: { lte: now } }] },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  for (const { id } of due) {
    if ((await planCampaign(db, id, now)) !== null) summary.started.push(id);
  }

  const pairs = await db.sendingPair.findMany({
    where: { status: "ACTIVE" },
    include: { warmupPlan: { include: { stages: true } } },
  });
  const day = formatUtcDay(now);
  await ensureCounters(
    db,
    redis,
    now,
    pairs.map((p) => p.id),
  );

  const sending = await db.campaign.findMany({
    where: { status: "SENDING" },
    orderBy: { startedAt: "asc" },
  });
  for (const campaign of sending) {
    const counts = await db.message.groupBy({
      by: ["status"],
      where: { campaignId: campaign.id, status: { in: ["QUEUED", "DISPATCHED"] } },
      _count: true,
    });
    const queued = counts.find((c) => c.status === "QUEUED")?._count ?? 0;
    const inFlight = counts.find((c) => c.status === "DISPATCHED")?._count ?? 0;
    if (queued === 0 && inFlight === 0) {
      const done = await db.campaign.updateMany({
        where: { id: campaign.id, status: "SENDING" },
        data: { status: "COMPLETED", completedAt: now },
      });
      if (done.count) summary.completed.push(campaign.id);
      continue;
    }
    if (queued === 0 || !isWithinSendWindow(campaign.sendWindowStart, campaign.sendWindowEnd, now))
      continue;

    let budget = Math.min(queued, deps.maxPerTick ?? 5_000);
    if (campaign.throttlePerHour) {
      const sentThisHour = Number(
        (await redis.get(throttleKey(campaign.id, hourBucket(now)))) ?? 0,
      );
      budget = Math.min(budget, Math.max(0, campaign.throttlePerHour - sentThisHour));
    }
    if (budget <= 0) continue;

    const eligible = pairs.filter((p) => p.brandId === null || p.brandId === campaign.brandId);
    const current = await usage(
      redis,
      day,
      eligible.map((p) => p.id),
    );
    const capacity = new Map(
      eligible.map((p) => {
        const cap = pairDailyCap(
          {
            status: p.status,
            warmupStartedOn: p.warmupStartedOn,
            warmupDay: p.warmupDay,
            capOverride: p.capOverride,
            stages: p.warmupPlan?.stages ?? [],
          },
          now,
        );
        return [p.id, Math.max(0, cap - (current.pairs.get(p.id) ?? 0))];
      }),
    );
    const globalLeft = Math.max(0, deps.globalDailyCap - current.global);
    const totalCapacity = Math.min(
      globalLeft,
      [...capacity.values()].reduce((a, b) => a + b, 0),
    );
    budget = Math.min(budget, totalCapacity);
    if (budget <= 0) continue;

    const candidates = await db.message.findMany({
      where: { campaignId: campaign.id, status: "QUEUED" },
      select: { id: true, contactId: true },
      orderBy: { id: "asc" },
      take: budget,
    });
    const { byPair } = assignPairs(candidates, capacity);

    const jobs: InjectJob[] = [];
    for (const [pairId, messageIds] of byPair) {
      const pair = pairs.find((p) => p.id === pairId);
      if (!pair) continue;
      const cap = capacity.get(pairId) ?? 0;
      const granted = await reserve(redis, day, pairId, messageIds.length, {
        pair: (current.pairs.get(pairId) ?? 0) + cap,
        global: deps.globalDailyCap,
      });
      const chosen = messageIds.slice(0, granted);
      if (!chosen.length) continue;

      const updated = await db.$executeRaw`
        UPDATE message SET status = 'DISPATCHED', pair_id = ${pairId}::uuid
        WHERE id = ANY(${chosen}::uuid[]) AND status = 'QUEUED'`;
      if (updated < chosen.length) await release(redis, day, pairId, chosen.length - updated);

      const ids =
        updated === chosen.length
          ? chosen
          : (
              await db.message.findMany({
                where: { id: { in: chosen }, status: "DISPATCHED", pairId },
                select: { id: true },
              })
            ).map((m) => m.id);
      for (let i = 0; i < ids.length; i += deps.chunkSize ?? 50) {
        jobs.push({
          campaignId: campaign.id,
          pairId,
          day,
          messageIds: ids.slice(i, i + (deps.chunkSize ?? 50)),
        });
      }
      summary.dispatched += ids.length;
    }

    if (jobs.length) {
      await deps.enqueueInject(jobs);
      if (campaign.throttlePerHour) {
        const key = throttleKey(campaign.id, hourBucket(now));
        const n = jobs.reduce((sum, j) => sum + j.messageIds.length, 0);
        await redis.multi().incrby(key, n).expire(key, 7_200).exec();
      }
    }
  }

  if (summary.dispatched || summary.started.length || summary.completed.length) {
    logger.info("dispatch tick", { ...summary });
  }
  return summary;
}
