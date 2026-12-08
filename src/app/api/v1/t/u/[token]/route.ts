import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { notFound } from "@/server/api/errors";
import { NO_STORE, tokenParams } from "@/server/events/public-tracking";
import { resolveUnsubscribe, unsubscribe } from "@/server/events/unsubscribe";
import { tokenSecrets } from "@/server/mail/tokens";

/**
 * RFC 8058 one-click unsubscribe: mailbox providers POST "List-Unsubscribe=One-Click" here.
 * No login, no confirmation; the address is suppressed before we answer.
 */
export const POST = apiRoute(
  {
    access: "public",
    params: tokenParams,
    rateLimit: { name: "t:unsub", limit: 120, windowMs: 60_000 },
  },
  async (ctx) => {
    const target = await resolveUnsubscribe(prisma, ctx.params.token, tokenSecrets(env()));
    if (!target) throw notFound("Subscription");
    await unsubscribe(prisma, target, "one-click");
    return new Response("Unsubscribed", {
      status: 200,
      headers: { "Content-Type": "text/plain", ...NO_STORE },
    });
  },
);

/** A person who opens the header URL directly gets the normal confirmation page. */
export const GET = apiRoute(
  {
    access: "public",
    params: tokenParams,
    rateLimit: { name: "t:unsub", limit: 120, windowMs: 60_000 },
  },
  // Same host as the link (track.<sending domain> in production, D-12), never the dashboard host.
  async (ctx) =>
    NextResponse.redirect(new URL(`/u/${encodeURIComponent(ctx.params.token)}`, ctx.req.url), 303),
);
