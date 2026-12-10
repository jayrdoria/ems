import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { badRequest, conflict, notFound } from "@/server/api/errors";
import { audit } from "@/server/audit";
import type { SessionUser } from "@/server/auth/session";
import { usage } from "@/server/dispatch/capacity";
import { pairDailyCap, warmupDay as calendarWarmupDay } from "@/server/dispatch/caps";
import { pairSuspensionKey, readHealth } from "@/server/events/health";
import { cancelMtaSuspension, suspendInMta, type MtaConfig } from "@/server/mta/client";
import { statRates, statsByScope } from "@/server/stats/scope-stats";
import { formatUtcDay, utcDayStart } from "@/server/time";

interface Deps {
  db: PrismaClient;
  redis: Redis;
  mta: MtaConfig;
}
interface Actor {
  user: SessionUser;
  ip: string;
}

export const pairIdParams = z.object({ id: z.string().uuid() });
export const pairActionParams = z.object({
  id: z.string().uuid(),
  action: z.enum(["activate", "pause", "resume", "disable"]),
});
export const pairActionBody = z.object({ reason: z.string().trim().max(300).optional() }).strict();
export const updatePairSchema = z
  .object({
    /** Lowers the plan's daily cap (never raises it). 0 is refused: use pause to stop a pair. */
    capOverride: z
      .number()
      .int()
      .min(1, "Use pause to stop a pair instead of a limit of 0")
      .max(10_000_000)
      .nullable()
      .optional(),
    brandId: z.string().uuid().nullable().optional(),
    /** Manual correction of the warmup position (audited). */
    warmupDay: z.number().int().min(1).max(365).optional(),
    warmupPlanId: z.string().uuid().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

/** Pairs with today's cap, usage and live health, plus totals over the range. */
export async function listPairs(
  deps: Pick<Deps, "db" | "redis">,
  from: Date,
  to: Date,
  now = new Date(),
) {
  const pairs = await deps.db.sendingPair.findMany({
    orderBy: { number: "asc" },
    include: {
      domain: { select: { name: true, status: true } },
      ip: { select: { address: true } },
      brand: { select: { id: true, slug: true, name: true } },
      warmupPlan: { include: { stages: { orderBy: { dayFrom: "asc" } } } },
      health: { orderBy: { day: "desc" }, take: 1 },
    },
  });
  const day = formatUtcDay(now);
  const used = await usage(
    deps.redis,
    day,
    pairs.map((p) => p.id),
  );
  const stats = await statsByScope(deps.db, "PAIR", from, to);
  return Promise.all(
    pairs.map(async (p) => {
      const capToday = pairDailyCap(
        {
          status: p.status,
          warmupStartedOn: p.warmupStartedOn,
          warmupDay: p.warmupDay,
          capOverride: p.capOverride,
          stages: p.warmupPlan?.stages ?? [],
        },
        now,
      );
      const totals = stats.byScope.get(p.id);
      return {
        id: p.id,
        number: p.number,
        tenant: `pair-${p.number}`,
        hostname: p.hostname,
        domain: p.domain,
        ip: p.ip.address,
        brand: p.brand,
        status: p.status,
        pausedReason: p.pausedReason,
        pausedAt: p.pausedAt,
        warmup: {
          planName: p.warmupPlan?.name ?? null,
          startedOn: p.warmupStartedOn,
          day: p.warmupDay ?? calendarWarmupDay(p.warmupStartedOn, now),
          capToday,
          usedToday: used.pairs.get(p.id) ?? 0,
          capOverride: p.capOverride,
        },
        liveToday: await readHealth(deps.redis, day, p.id),
        lastSnapshot: p.health[0] ?? null,
        totals: totals ?? null,
        rates: totals ? statRates(totals) : null,
      };
    }),
  );
}

export async function pairHealthHistory(db: PrismaClient, id: string) {
  if (!(await db.sendingPair.findUnique({ where: { id }, select: { id: true } })))
    throw notFound("Pair");
  return db.domainHealthSnapshot.findMany({
    where: { pairId: id },
    orderBy: { day: "desc" },
    take: 60,
  });
}

async function suspendTenant(deps: Deps, pairId: string, tenant: string, reason: string) {
  try {
    const id = await suspendInMta(deps.mta, { tenant }, reason, "720h");
    await deps.redis.set(pairSuspensionKey(pairId), id, "EX", 31 * 86_400);
  } catch (err) {
    logger.error("could not suspend pair in MTA (dispatch to it has stopped)", { pairId, err });
  }
}

async function liftTenant(deps: Deps, pairId: string) {
  const id = await deps.redis.get(pairSuspensionKey(pairId));
  if (!id) return;
  try {
    await cancelMtaSuspension(deps.mta, id);
    await deps.redis.del(pairSuspensionKey(pairId));
  } catch (err) {
    logger.error("could not lift MTA suspension for pair", { pairId, err });
  }
}

/**
 * activate: DRAFT → ACTIVE, starts warmup at day 1 today (needs a warmup plan and an ACTIVE domain).
 * pause/resume: stop/restart dispatch and KumoMTA delivery. disable: permanent stop.
 */
export async function pairAction(
  deps: Deps,
  actor: Actor,
  id: string,
  action: z.infer<typeof pairActionParams>["action"],
  reason?: string,
  now = new Date(),
) {
  const pair = await deps.db.sendingPair.findUnique({ where: { id }, include: { domain: true } });
  if (!pair) throw notFound("Pair");
  const tenant = `pair-${pair.number}`;
  let data: Parameters<PrismaClient["sendingPair"]["update"]>[0]["data"];

  switch (action) {
    case "activate":
      if (pair.status !== "DRAFT")
        throw conflict(`Pair is ${pair.status.toLowerCase()}, not a draft`);
      if (!pair.warmupPlanId) throw badRequest("Assign a warmup plan before activating");
      if (pair.domain.status !== "ACTIVE")
        throw badRequest("The domain is not ready (DNS/PTR not confirmed)");
      data = { status: "ACTIVE", warmupStartedOn: utcDayStart(now), warmupDay: 1 };
      break;
    case "pause":
      if (pair.status !== "ACTIVE") throw conflict(`Pair is ${pair.status.toLowerCase()}`);
      data = {
        status: "PAUSED",
        pausedReason: reason ?? `paused by ${actor.user.email}`,
        pausedAt: now,
      };
      await suspendTenant(deps, id, tenant, `paused by ${actor.user.email}`);
      break;
    case "resume":
      if (pair.status !== "PAUSED") throw conflict(`Pair is ${pair.status.toLowerCase()}`);
      data = { status: "ACTIVE", pausedReason: null, pausedAt: null };
      await liftTenant(deps, id);
      break;
    case "disable":
      if (pair.status === "DISABLED") throw conflict("Pair is already disabled");
      data = {
        status: "DISABLED",
        pausedReason: reason ?? `disabled by ${actor.user.email}`,
        pausedAt: now,
      };
      await suspendTenant(deps, id, tenant, `disabled by ${actor.user.email}`);
      break;
  }
  const updated = await deps.db.sendingPair.update({ where: { id }, data });
  await audit(deps.db, {
    actorId: actor.user.id,
    action: `pair.${action}`,
    entityType: "sending_pair",
    entityId: id,
    metadata: { number: pair.number, reason: reason ?? null },
    ip: actor.ip,
  });
  return updated;
}

export async function updatePair(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: z.infer<typeof updatePairSchema>,
) {
  const before = await db.sendingPair.findUnique({ where: { id } });
  if (!before) throw notFound("Pair");
  const updated = await db.sendingPair.update({ where: { id }, data: input });
  await audit(db, {
    actorId: actor.user.id,
    action: "pair.update",
    entityType: "sending_pair",
    entityId: id,
    metadata: {
      changes: input,
      before: {
        capOverride: before.capOverride,
        brandId: before.brandId,
        warmupDay: before.warmupDay,
      },
    },
    ip: actor.ip,
  });
  return updated;
}
