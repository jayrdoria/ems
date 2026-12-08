import { Prisma, type PrismaClient } from "@prisma/client";
import { addUtcMonths, formatUtcDay, utcMonthStart } from "@/server/time";

/** Partition tables are always named event_YYYY_MM in schema event_partitions (ADR-0006). */
const PARTITION_NAME = /^event_(\d{4})_(\d{2})$/;
export const PARTITION_SCHEMA = "event_partitions";

export interface EventPartition {
  name: string;
  /** Inclusive lower bound (UTC month start). */
  from: Date;
  /** Exclusive upper bound (next UTC month start). */
  to: Date;
}

export function eventPartitionName(date: Date): string {
  const month = utcMonthStart(date);
  return `event_${month.getUTCFullYear()}_${String(month.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Safe identifier for dynamic SQL: only names matching our own pattern are ever interpolated. */
export function partitionIdentifier(name: string): Prisma.Sql {
  if (!PARTITION_NAME.test(name)) throw new Error(`Not an event partition name: ${name}`);
  return Prisma.raw(`"${PARTITION_SCHEMA}"."${name}"`);
}

export async function eventPartitionExists(db: PrismaClient, date: Date): Promise<boolean> {
  const qualified = `${PARTITION_SCHEMA}.${eventPartitionName(date)}`;
  const rows = await db.$queryRaw<{ exists: boolean }[]>`
    SELECT to_regclass(${qualified}) IS NOT NULL AS "exists"`;
  return rows[0]?.exists === true;
}

export async function listEventPartitions(db: PrismaClient): Promise<EventPartition[]> {
  const rows = await db.$queryRaw<{ name: string }[]>`
    SELECT c.relname AS name
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE i.inhparent = 'public.event'::regclass AND n.nspname = ${PARTITION_SCHEMA}
    ORDER BY c.relname`;
  return rows.flatMap(({ name }) => {
    const match = PARTITION_NAME.exec(name);
    if (!match) return [];
    const from = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
    return [{ name, from, to: addUtcMonths(from, 1) }];
  });
}

/** Makes sure partitions exist from `monthsBack` before to `monthsAhead` after `now`. Returns how many were created. */
export async function ensureEventPartitions(
  db: PrismaClient,
  { now = new Date(), monthsBack = 0, monthsAhead = 2 } = {},
): Promise<number> {
  const from = formatUtcDay(addUtcMonths(utcMonthStart(now), -monthsBack));
  const to = formatUtcDay(addUtcMonths(utcMonthStart(now), monthsAhead));
  const rows = await db.$queryRaw<{ created: number }[]>`
    SELECT ensure_event_partitions(${from}::date, ${to}::date) AS created`;
  return rows[0]?.created ?? 0;
}
