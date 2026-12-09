import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { redis } from "@/lib/redis";
import { apiRoute } from "@/server/api/handler";
import { campaignChecklist } from "@/server/campaigns/checklist";
import { campaignIdParams } from "@/server/campaigns/service";

/** Pre-send review: recipients, suppressions, domain auth, unsubscribe, content, cap headroom. */
export const GET = apiRoute({ access: "user", params: campaignIdParams }, async (ctx) => ({
  checklist: await campaignChecklist(
    { db: prisma, redis: redis(), globalDailyCap: env().GLOBAL_DAILY_SEND_CAP },
    ctx.user,
    ctx.params.id,
  ),
}));
