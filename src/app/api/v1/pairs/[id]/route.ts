import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { pairIdParams, updatePair, updatePairSchema } from "@/server/pairs/service";

/** Admin: cap override, brand assignment, warmup plan/day correction (all audited). */
export const PATCH = apiRoute(
  { access: "admin", params: pairIdParams, body: updatePairSchema },
  async (ctx) => ({
    pair: await updatePair(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id, ctx.body),
  }),
);
