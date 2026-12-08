import { apiRoute } from "@/server/api/handler";
import { NO_STORE, PIXEL, recordHit, tokenParams, verify } from "@/server/events/public-tracking";

/** Open pixel: always a 1×1 GIF, whatever the token (no oracle for token validity). */
export const GET = apiRoute(
  {
    access: "public",
    params: tokenParams,
    rateLimit: { name: "t:open", limit: 6_000, windowMs: 60_000 },
  },
  async (ctx) => {
    const result = verify(ctx.params.token, "open");
    if (result.ok && !result.expired) await recordHit(ctx.req, "open", result.payload.messageId);
    return new Response(new Uint8Array(PIXEL), {
      headers: { "Content-Type": "image/gif", "Content-Length": String(PIXEL.length), ...NO_STORE },
    });
  },
);
