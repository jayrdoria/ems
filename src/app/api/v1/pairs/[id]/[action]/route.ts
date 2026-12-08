import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { apiRoute } from "@/server/api/handler";
import { mtaConfig } from "@/server/campaigns/deps";
import { pairAction, pairActionBody, pairActionParams } from "@/server/pairs/service";

/** Admin: activate | pause | resume | disable. Body optional: { reason }. */
export const POST = apiRoute(
  { access: "admin", params: pairActionParams, body: pairActionBody.optional() },
  async (ctx) => ({
    pair: await pairAction(
      { db: prisma, redis: redis(), mta: mtaConfig() },
      { user: ctx.user, ip: ctx.ip },
      ctx.params.id,
      ctx.params.action,
      ctx.body?.reason,
    ),
  }),
);
