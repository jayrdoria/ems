import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { apiRoute } from "@/server/api/handler";
import { ApiError, badRequest } from "@/server/api/errors";
import { parseJsonText, readRawBody } from "@/server/api/request";
import { logRecordBatchSchema, verifyWebhookSignature } from "@/server/mta/webhook";
import { enqueueMtaBatch } from "@/server/queue/queues";

/**
 * KumoMTA log hook (ADR-0004): verify the HMAC signature over the raw body, validate the batch
 * envelope, queue it, return 202. No DB work in the request, so bursts never back up Kumo.
 * Status codes drive Kumo's retries: 400 = drop this batch, anything else non-2xx = retry.
 */
export const POST = apiRoute(
  {
    access: "public",
    rateLimit: { name: "webhook:mta", limit: 20_000, windowMs: 60_000 },
  },
  async (ctx) => {
    const body = await readRawBody(ctx.req, 10_000_000);
    const check = verifyWebhookSignature(
      env().MTA_WEBHOOK_SECRET,
      {
        timestamp: ctx.req.headers.get("x-ems-timestamp"),
        signature: ctx.req.headers.get("x-ems-signature"),
      },
      body,
    );
    if (check !== "ok") {
      logger.warn("mta webhook signature rejected", { reason: check, ip: ctx.ip });
      // 401, not 400: a rotated secret must make Kumo retry, not drop events.
      throw new ApiError(401, "INVALID_SIGNATURE", "Invalid webhook signature");
    }
    const parsed = logRecordBatchSchema.safeParse(parseJsonText(body));
    if (!parsed.success) throw badRequest("Invalid log record batch");
    await enqueueMtaBatch(parsed.data);
    return new Response(null, { status: 202 });
  },
);
