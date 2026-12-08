import { apiRoute } from "@/server/api/handler";
import { campaignDeps } from "@/server/campaigns/deps";
import { campaignAction, campaignActionParams } from "@/server/campaigns/service";

/** schedule | approve (admin) | reject (admin) | pause | resume | cancel */
export const POST = apiRoute({ access: "user", params: campaignActionParams }, async (ctx) => ({
  campaign: await campaignAction(
    campaignDeps(),
    { user: ctx.user, ip: ctx.ip },
    ctx.params.id,
    ctx.params.action,
  ),
}));
