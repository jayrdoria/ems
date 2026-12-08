import { env } from "@/lib/env";
import { apiRoute } from "@/server/api/handler";
import { campaignDeps } from "@/server/campaigns/deps";
import { campaignIdParams, testSend, testSendSchema } from "@/server/campaigns/service";

export const POST = apiRoute(
  {
    access: "user",
    params: campaignIdParams,
    body: testSendSchema,
    rateLimit: { name: "test-send", limit: 30, windowMs: 60 * 60_000 },
  },
  async (ctx) =>
    testSend(
      {
        ...campaignDeps(),
        tokenSecret: env().TOKEN_SIGNING_SECRET,
        trackingBase: env().TRACKING_BASE_URL,
      },
      { user: ctx.user, ip: ctx.ip },
      ctx.params.id,
      ctx.body,
    ),
);
