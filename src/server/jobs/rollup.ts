import type { PrismaClient } from "@prisma/client";
import { addUtcDays, formatUtcDay, utcDayStart } from "@/server/time";
import { eventPartitionExists } from "./event-partitions";

export class RollupError extends Error {
  override name = "RollupError";
}

/**
 * Recomputes daily_stat for one UTC day, for every scope (GLOBAL, BRAND, CAMPAIGN, PAIR),
 * from raw events. Replaces that day's rows atomically. A GLOBAL row is always written,
 * even for a day with no events, so retention can tell "rolled up" from "missing".
 *
 * Refuses to run when the day's raw partition no longer exists: recomputing then would
 * wipe the only remaining copy of that day's stats.
 */
export async function rollupDay(db: PrismaClient, date: Date): Promise<number> {
  const start = utcDayStart(date);
  const end = addUtcDays(start, 1);
  const day = formatUtcDay(start);

  if (!(await eventPartitionExists(db, start))) {
    throw new RollupError(`No raw event partition for ${day}; refusing to overwrite its rollups`);
  }

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`DELETE FROM daily_stat WHERE day = ${day}::date`;
    return tx.$executeRaw`
      INSERT INTO daily_stat (
        scope, scope_id, day,
        injected, delivered, deferred, bounce_hard, bounce_soft, complaints,
        opens, unique_opens, machine_opens, clicks, unique_clicks, bot_clicks, unsubscribes,
        computed_at
      )
      SELECT
        (CASE
          WHEN GROUPING(e.campaign_id) = 0 THEN 'CAMPAIGN'
          WHEN GROUPING(e.pair_id) = 0 THEN 'PAIR'
          WHEN GROUPING(c.brand_id) = 0 THEN 'BRAND'
          ELSE 'GLOBAL'
        END)::"StatScope",
        CASE
          WHEN GROUPING(e.campaign_id) = 0 THEN e.campaign_id::text
          WHEN GROUPING(e.pair_id) = 0 THEN e.pair_id::text
          WHEN GROUPING(c.brand_id) = 0 THEN c.brand_id::text
          ELSE ''
        END,
        ${day}::date,
        count(*) FILTER (WHERE e.type = 'INJECTED'),
        count(*) FILTER (WHERE e.type = 'DELIVERED'),
        count(*) FILTER (WHERE e.type = 'DEFERRED'),
        count(*) FILTER (WHERE e.type = 'BOUNCE_HARD'),
        count(*) FILTER (WHERE e.type = 'BOUNCE_SOFT'),
        count(*) FILTER (WHERE e.type = 'COMPLAINT'),
        count(*) FILTER (WHERE e.type = 'OPEN'),
        count(DISTINCT e.message_id) FILTER (WHERE e.type = 'OPEN' AND NOT e.is_machine),
        count(*) FILTER (WHERE e.type = 'OPEN' AND e.is_machine),
        count(*) FILTER (WHERE e.type = 'CLICK'),
        count(DISTINCT e.message_id) FILTER (WHERE e.type = 'CLICK' AND NOT e.is_machine),
        count(*) FILTER (WHERE e.type = 'CLICK' AND e.is_machine),
        count(*) FILTER (WHERE e.type = 'UNSUBSCRIBE'),
        now()
      FROM event e
      LEFT JOIN campaign c ON c.id = e.campaign_id
      WHERE e.occurred_at >= ${start} AND e.occurred_at < ${end}
      GROUP BY GROUPING SETS ((e.campaign_id), (e.pair_id), (c.brand_id), ())
      HAVING NOT (
        (GROUPING(e.campaign_id) = 0 AND e.campaign_id IS NULL)
        OR (GROUPING(e.pair_id) = 0 AND e.pair_id IS NULL)
        OR (GROUPING(c.brand_id) = 0 AND c.brand_id IS NULL)
      )`;
  });
}

/** Rolls up each day in order; stops at the first failure so nothing is silently skipped. */
export async function rollupDays(db: PrismaClient, days: Date[]): Promise<number> {
  let rows = 0;
  for (const day of days) rows += await rollupDay(db, day);
  return rows;
}
