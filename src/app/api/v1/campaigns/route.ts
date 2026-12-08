import { prisma } from "@/lib/db";
import { apiRoute, created } from "@/server/api/handler";
import { createCampaign, createCampaignSchema, listCampaigns } from "@/server/campaigns/service";

export const GET = apiRoute({ access: "user" }, async () => ({
  campaigns: await listCampaigns(prisma),
}));

export const POST = apiRoute({ access: "user", body: createCampaignSchema }, async (ctx) =>
  created({ campaign: await createCampaign(prisma, { user: ctx.user, ip: ctx.ip }, ctx.body) }),
);
