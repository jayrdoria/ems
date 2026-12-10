import type { PrismaClient } from "@prisma/client";
import { addUtcDays, addUtcMonths, parseUtcDay, utcDayStart } from "@/server/time";
import { listEventPartitions, partitionIdentifier } from "./event-partitions";
import { computeMessageStats } from "@/server/stats/campaign-summary";
import { rollupDay } from "./rollup";

export interface PartitionRetentionResult {
  dropped: string[];
  /** Days that had no rollup yet and were rolled up before their partition was dropped. */
  rolledUp: string[];
}

/**
 * Drops whole monthly event partitions that end on or before `now - retentionDays`,
 * after making sure every day in them has a rollup (ADR-0006).
 */
export async function dropExpiredEventPartitions(
  db: PrismaClient,
  { now = new Date(), retentionDays }: { now?: Date; retentionDays: number },
): Promise<PartitionRetentionResult> {
  const cutoff = addUtcDays(utcDayStart(now), -retentionDays);
  const result: PartitionRetentionResult = { dropped: [], rolledUp: [] };

  for (const partition of await listEventPartitions(db)) {
    if (partition.to > cutoff) continue;
    const table = partitionIdentifier(partition.name);

    const missing = await db.$queryRaw<{ day: string }[]>`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day
      FROM (SELECT DISTINCT (occurred_at AT TIME ZONE 'UTC')::date AS day FROM ${table}) d
      WHERE NOT EXISTS (
        SELECT 1 FROM daily_stat s WHERE s.scope = 'GLOBAL' AND s.scope_id = '' AND s.day = d.day
      )
      ORDER BY d.day`;
    for (const { day } of missing) {
      await rollupDay(db, parseUtcDay(day));
      result.rolledUp.push(day);
    }

    await db.$transaction([
      db.$executeRaw`ALTER TABLE event DETACH PARTITION ${table}`,
      db.$executeRaw`DROP TABLE ${table}`,
    ]);
    result.dropped.push(partition.name);
  }
  return result;
}

/**
 * Freezes the message-derived numbers (status counts, unique opens/clicks) of every campaign
 * that is about to lose message rows, so its page keeps showing them afterwards.
 */
export async function freezeExpiringCampaignStats(db: PrismaClient, cutoff: Date): Promise<number> {
  const campaigns = await db.$queryRaw<{ id: string }[]>`
    SELECT c.id FROM campaign c
    WHERE c.message_stats IS NULL
      AND EXISTS (SELECT 1 FROM message m WHERE m.campaign_id = c.id AND m.created_at < ${cutoff})`;
  for (const { id } of campaigns) {
    const stats = await computeMessageStats(db, id);
    await db.campaign.update({ where: { id }, data: { messageStats: { ...stats } } });
  }
  return campaigns.length;
}

/** Deletes message rows created before `now - retentionMonths`, in batches. Returns the count. */
export async function deleteExpiredMessages(
  db: PrismaClient,
  {
    now = new Date(),
    retentionMonths,
    batchSize = 10_000,
  }: { now?: Date; retentionMonths: number; batchSize?: number },
): Promise<number> {
  const cutoff = addUtcMonths(utcDayStart(now), -retentionMonths);
  await freezeExpiringCampaignStats(db, cutoff);
  let total = 0;
  for (;;) {
    const deleted = await db.$executeRaw`
      DELETE FROM message WHERE id IN (
        SELECT id FROM message WHERE created_at < ${cutoff} ORDER BY created_at LIMIT ${batchSize}
      )`;
    total += deleted;
    if (deleted < batchSize) return total;
  }
}
