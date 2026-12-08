import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { pairHealthHistory, pairIdParams } from "@/server/pairs/service";

/** Daily health snapshots (last 60 days) with the warmup decision taken each day. */
export const GET = apiRoute({ access: "user", params: pairIdParams }, async (ctx) => ({
  snapshots: await pairHealthHistory(prisma, ctx.params.id),
}));
