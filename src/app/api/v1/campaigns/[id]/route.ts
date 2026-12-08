import { prisma } from "@/lib/db";
import { apiRoute, noContent } from "@/server/api/handler";
import {
  campaignIdParams,
  deleteCampaign,
  estimateRecipients,
  getCampaign,
  updateCampaign,
  updateCampaignSchema,
} from "@/server/campaigns/service";

export const GET = apiRoute({ access: "user", params: campaignIdParams }, async (ctx) => {
  const campaign = await getCampaign(prisma, ctx.params.id);
  const estimatedRecipients =
    campaign.status === "DRAFT" ? await estimateRecipients(prisma, campaign.listId) : null;
  return { campaign, estimatedRecipients };
});

export const PATCH = apiRoute(
  { access: "user", params: campaignIdParams, body: updateCampaignSchema },
  async (ctx) => ({
    campaign: await updateCampaign(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id, ctx.body),
  }),
);

export const DELETE = apiRoute({ access: "user", params: campaignIdParams }, async (ctx) => {
  await deleteCampaign(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id);
  return noContent();
});
