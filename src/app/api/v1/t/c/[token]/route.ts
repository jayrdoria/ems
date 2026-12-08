import { apiRoute } from "@/server/api/handler";
import { notFound } from "@/server/api/errors";
import {
  clickTarget,
  NO_STORE,
  recordHit,
  tokenParams,
  verify,
} from "@/server/events/public-tracking";

/**
 * Click redirect. The token carries only the message id and link position; the target URL
 * comes from the campaign's stored links, so this can never be used as an open redirect.
 * Expired-but-genuine tokens still redirect (old emails keep working) without recording.
 */
export const GET = apiRoute(
  {
    access: "public",
    params: tokenParams,
    rateLimit: { name: "t:click", limit: 1_200, windowMs: 60_000 },
  },
  async (ctx) => {
    const result = verify(ctx.params.token, "click");
    if (!result.ok) throw notFound("Link");
    const target = await clickTarget(result.payload.messageId, result.payload.position);
    if (!target) throw notFound("Link");
    if (!result.expired)
      await recordHit(ctx.req, "click", result.payload.messageId, result.payload.position);
    return new Response(null, { status: 302, headers: { Location: target, ...NO_STORE } });
  },
);
