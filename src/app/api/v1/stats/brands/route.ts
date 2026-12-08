import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import {
  rangeQuery,
  resolveRange,
  STAT_NOTES,
  statRates,
  statsByScope,
} from "@/server/stats/scope-stats";
import { formatUtcDay } from "@/server/time";

export const GET = apiRoute({ access: "user", query: rangeQuery }, async (ctx) => {
  const { from, to } = resolveRange(ctx.query);
  const [brands, stats] = await Promise.all([
    prisma.brand.findMany({
      orderBy: { name: "asc" },
      select: { id: true, slug: true, name: true },
    }),
    statsByScope(prisma, "BRAND", from, to),
  ]);
  return {
    range: { from: formatUtcDay(from), to: formatUtcDay(to) },
    brands: brands.map((b) => {
      const totals = stats.byScope.get(b.id) ?? null;
      return { ...b, totals, rates: totals ? statRates(totals) : null };
    }),
    computedAt: stats.computedAt?.toISOString() ?? null,
    notes: STAT_NOTES,
  };
});
