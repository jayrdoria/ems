import type { PrismaClient, StatScope } from "@prisma/client";
import { z } from "zod";
import { badRequest } from "@/server/api/errors";
import { addUtcDays, formatUtcDay, parseUtcDay, utcDayStart } from "@/server/time";

/**
 * Dashboard stats read daily_stat only (ADR-0006). Today's row is refreshed every few minutes
 * by the rollup job, so numbers can be up to ~5 minutes behind; `computedAt` says how fresh.
 */
export const rangeQuery = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

export const STAT_NOTES = {
  opens:
    "Opens are directional: Apple Mail Privacy Protection and security scanners open emails automatically. Machine opens are counted separately.",
  clicks: "Clicks exclude bot clicks (security scanners, instant clicks, multi-link bursts).",
  uniques:
    "Unique opens/clicks here are summed per day; a person opening on two days counts twice. Campaign pages show exact uniques.",
} as const;

export interface Totals {
  injected: number;
  delivered: number;
  deferred: number;
  bounceHard: number;
  bounceSoft: number;
  complaints: number;
  opens: number;
  uniqueOpens: number;
  machineOpens: number;
  clicks: number;
  uniqueClicks: number;
  botClicks: number;
  unsubscribes: number;
}

const COLUMNS = [
  "injected",
  "delivered",
  "deferred",
  "bounceHard",
  "bounceSoft",
  "complaints",
  "opens",
  "uniqueOpens",
  "machineOpens",
  "clicks",
  "uniqueClicks",
  "botClicks",
  "unsubscribes",
] as const satisfies readonly (keyof Totals)[];

const ratio = (a: number, b: number) => (b > 0 ? a / b : 0);

export function statRates(t: Totals) {
  return {
    deliveryRate: ratio(t.delivered, t.injected),
    hardBounceRate: ratio(t.bounceHard, t.injected),
    complaintRate: ratio(t.complaints, t.delivered),
    /** Human opens only (machine opens excluded). */
    openRate: ratio(t.uniqueOpens, t.delivered),
    clickRate: ratio(t.uniqueClicks, t.delivered),
    unsubscribeRate: ratio(t.unsubscribes, t.delivered),
  };
}

/** Defaults to the last 30 days (UTC, inclusive); at most 400 days. */
export function resolveRange(q: z.infer<typeof rangeQuery>, now = new Date()) {
  const to = q.to ? parseUtcDay(q.to) : utcDayStart(now);
  const from = q.from ? parseUtcDay(q.from) : addUtcDays(to, -29);
  if (from > to) throw badRequest("`from` must not be after `to`");
  if ((to.getTime() - from.getTime()) / 86_400_000 > 400)
    throw badRequest("Range is limited to 400 days");
  return { from, to };
}

const emptyTotals = (): Totals => ({
  injected: 0,
  delivered: 0,
  deferred: 0,
  bounceHard: 0,
  bounceSoft: 0,
  complaints: 0,
  opens: 0,
  uniqueOpens: 0,
  machineOpens: 0,
  clicks: 0,
  uniqueClicks: 0,
  botClicks: 0,
  unsubscribes: 0,
});

function pickTotals(row: Totals): Totals {
  const t = emptyTotals();
  for (const c of COLUMNS) t[c] = row[c];
  return t;
}

type Row = { scopeId: string; day: Date; computedAt: Date } & Totals;

export async function statsByScope(db: PrismaClient, scope: StatScope, from: Date, to: Date) {
  const rows: Row[] = await db.dailyStat.findMany({
    where: { scope, day: { gte: from, lte: to } },
    orderBy: { day: "asc" },
  });
  const byScope = new Map<string, Totals>();
  let computedAt: Date | null = null;
  for (const row of rows) {
    const t = byScope.get(row.scopeId) ?? emptyTotals();
    for (const c of COLUMNS) t[c] += row[c];
    byScope.set(row.scopeId, t);
    if (!computedAt || row.computedAt > computedAt) computedAt = row.computedAt;
  }
  return { rows, byScope, computedAt };
}

export async function overview(db: PrismaClient, from: Date, to: Date) {
  const { rows, byScope, computedAt } = await statsByScope(db, "GLOBAL", from, to);
  const totals = byScope.get("") ?? emptyTotals();
  return {
    range: { from: formatUtcDay(from), to: formatUtcDay(to) },
    totals,
    rates: statRates(totals),
    series: rows.map((r) => ({ day: formatUtcDay(r.day), ...pickTotals(r) })),
    computedAt: computedAt?.toISOString() ?? null,
    notes: STAT_NOTES,
  };
}
