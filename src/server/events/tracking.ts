import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { z } from "zod";
import { isBotClick, isMachineOpen } from "./machine";

/** Queued by the public pixel/click endpoints; processed by the worker (ADR-0004). */
export const trackingHit = z.object({
  kind: z.enum(["open", "click"]),
  messageId: z.string().uuid(),
  position: z.number().int().min(0).max(0xffff).default(0),
  ip: z.string().max(64),
  userAgent: z.string().max(512).nullable(),
  method: z.string().max(10),
  at: z.string(),
});
export type TrackingHit = z.infer<typeof trackingHit>;

const burstKey = (messageId: string) => `ems:clickburst:${messageId}`;

/**
 * Records one open or click. Human (non-machine) hits also set first_opened_at /
 * first_clicked_at, which drive the unique counts (a click implies an open).
 * Hits for unknown messages (test sends, deleted messages) are ignored.
 */
export async function processTrackingHit(
  deps: { db: PrismaClient; redis: Redis },
  hit: TrackingHit,
): Promise<"recorded" | "ignored"> {
  const { db, redis } = deps;
  const at = new Date(hit.at);
  const message = await db.message.findUnique({
    where: { id: hit.messageId },
    select: { id: true, campaignId: true, contactId: true, pairId: true, injectedAt: true },
  });
  if (!message) return "ignored";

  const sinceInjection = message.injectedAt
    ? (at.getTime() - message.injectedAt.getTime()) / 1000
    : null;
  const req = { ip: hit.ip, userAgent: hit.userAgent, method: hit.method };

  let machine: boolean;
  let linkId: string | null = null;
  if (hit.kind === "open") {
    machine = isMachineOpen(req, sinceInjection);
  } else {
    const [[, before]] = (await redis
      .multi()
      .incr(burstKey(message.id))
      .expire(burstKey(message.id), 3)
      .exec()) as [[Error | null, number]];
    machine = isBotClick(req, sinceInjection, Number(before) - 1);
    linkId =
      (
        await db.campaignLink.findUnique({
          where: {
            campaignId_position: { campaignId: message.campaignId, position: hit.position },
          },
          select: { id: true },
        })
      )?.id ?? null;
  }

  await db.event.create({
    data: {
      id: randomUUID(),
      occurredAt: at,
      type: hit.kind === "open" ? "OPEN" : "CLICK",
      messageId: message.id,
      campaignId: message.campaignId,
      contactId: message.contactId,
      pairId: message.pairId,
      linkId,
      isMachine: machine,
      metadata: {
        ua: hit.userAgent?.slice(0, 200) ?? null,
        ...(hit.kind === "click" ? { position: hit.position } : {}),
      },
    },
  });

  if (!machine) {
    await db.message.updateMany({
      where: { id: message.id, firstOpenedAt: null },
      data: { firstOpenedAt: at },
    });
    if (hit.kind === "click") {
      await db.message.updateMany({
        where: { id: message.id, firstClickedAt: null },
        data: { firstClickedAt: at },
      });
    }
  }
  return "recorded";
}
