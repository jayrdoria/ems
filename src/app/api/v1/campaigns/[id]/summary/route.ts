import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { campaignIdParams } from "@/server/campaigns/service";
import { getCampaignSummary } from "@/server/stats/campaign-summary";

export const GET = apiRoute({ access: "user", params: campaignIdParams }, async (ctx) => ({
  summary: await getCampaignSummary(prisma, ctx.params.id),
}));
