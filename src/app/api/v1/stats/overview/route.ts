import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { overview, rangeQuery, resolveRange } from "@/server/stats/scope-stats";

/** Totals, rates and a daily series for all sending (GLOBAL scope). ?from=YYYY-MM-DD&to=… */
export const GET = apiRoute({ access: "user", query: rangeQuery }, async (ctx) => {
  const { from, to } = resolveRange(ctx.query);
  return overview(prisma, from, to);
});
