import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { apiRoute } from "@/server/api/handler";
import { listPairs } from "@/server/pairs/service";
import { rangeQuery, resolveRange, STAT_NOTES } from "@/server/stats/scope-stats";
import { formatUtcDay } from "@/server/time";

/** Per-pair health: warmup position, today's cap/usage, live counters, totals over the range. */
export const GET = apiRoute({ access: "user", query: rangeQuery }, async (ctx) => {
  const { from, to } = resolveRange(ctx.query);
  return {
    range: { from: formatUtcDay(from), to: formatUtcDay(to) },
    pairs: await listPairs({ db: prisma, redis: redis() }, from, to),
    notes: STAT_NOTES,
  };
});
