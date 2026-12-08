import type { NextRequest } from "next/server";
import { z } from "zod";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { clientIp } from "@/server/api/request";
import { tokenSecrets, verifyToken, type TokenKind } from "@/server/mail/tokens";
import { enqueueTrackingHit } from "@/server/queue/queues";

export const tokenParams = z.object({ token: z.string().min(10).max(120) });

/** 1×1 transparent GIF. */
export const PIXEL = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);

export const NO_STORE = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
} as const;

export function verify(token: string, kind: TokenKind) {
  return verifyToken(token, tokenSecrets(env()), { expectedKind: kind });
}

/** Queues an open/click; failures are logged, never surfaced (the recipient must not notice). */
export async function recordHit(
  req: NextRequest,
  kind: "open" | "click",
  messageId: string,
  position = 0,
): Promise<void> {
  try {
    await enqueueTrackingHit({
      kind,
      messageId,
      position,
      ip: clientIp(req.headers),
      userAgent: req.headers.get("user-agent")?.slice(0, 512) ?? null,
      method: req.method,
      at: new Date().toISOString(),
    });
  } catch (err) {
    logger.error("could not queue tracking hit", { kind, err });
  }
}

/** Campaign links rarely change once sending starts; cache them briefly per process. */
const linkCache = new Map<string, { url: string | null; expires: number }>();

export async function clickTarget(messageId: string, position: number): Promise<string | null> {
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    select: { campaignId: true },
  });
  if (!message) return null;
  const key = `${message.campaignId}:${position}`;
  const cached = linkCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.url;
  const link = await prisma.campaignLink.findUnique({
    where: { campaignId_position: { campaignId: message.campaignId, position } },
    select: { url: true },
  });
  if (linkCache.size > 5_000) linkCache.clear();
  linkCache.set(key, { url: link?.url ?? null, expires: Date.now() + 60_000 });
  return link?.url ?? null;
}
