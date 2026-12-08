import type { PrismaClient } from "@prisma/client";
import { verifyToken } from "@/server/mail/tokens";

export type UnsubscribeSource = "one-click" | "page";

export interface UnsubscribeTarget {
  messageId: string;
  email: string;
  brandName: string;
  alreadySuppressed: boolean;
}

/**
 * Resolves an unsubscribe token. The signature must be valid; expiry is ignored on purpose:
 * an opt-out link must keep working (EMS-PLAN §3.2), even past the token's nominal lifetime.
 */
export async function resolveUnsubscribe(
  db: PrismaClient,
  token: string,
  secrets: readonly string[],
): Promise<UnsubscribeTarget | null> {
  const verified = verifyToken(token, secrets, { expectedKind: "unsubscribe" });
  if (!verified.ok) return null;
  const message = await db.message.findUnique({
    where: { id: verified.payload.messageId },
    select: { id: true, email: true, campaign: { select: { brand: { select: { name: true } } } } },
  });
  if (!message) return null;
  const suppression = await db.suppression.findUnique({
    where: { email: message.email },
    select: { email: true },
  });
  return {
    messageId: message.id,
    email: message.email,
    brandName: message.campaign.brand.name,
    alreadySuppressed: suppression !== null,
  };
}

/**
 * Suppresses the address immediately and synchronously (before responding), so nothing queued
 * can still go out to it: injectors re-check suppression before every message.
 * Idempotent: repeated clicks/POSTs add nothing.
 */
export async function unsubscribe(
  db: PrismaClient,
  target: Pick<UnsubscribeTarget, "messageId" | "email">,
  source: UnsubscribeSource,
  now = new Date(),
): Promise<void> {
  const message = await db.message.findUniqueOrThrow({
    where: { id: target.messageId },
    select: { campaignId: true, contactId: true, pairId: true },
  });
  // One statement: the UNSUBSCRIBE event is written only when the suppression row is new, so
  // repeated clicks (even days apart) never count twice.
  await db.$executeRaw`
    WITH s AS (
      INSERT INTO suppression (email, reason, source, campaign_id, message_id, created_at)
      VALUES (${target.email}, 'UNSUBSCRIBE', ${source}, ${message.campaignId}::uuid, ${target.messageId}::uuid, ${now})
      ON CONFLICT (email) DO NOTHING
      RETURNING email
    )
    INSERT INTO event (id, occurred_at, type, message_id, campaign_id, contact_id, pair_id, dedupe_key, metadata, created_at)
    SELECT gen_random_uuid(), ${now}, 'UNSUBSCRIBE', ${target.messageId}::uuid, ${message.campaignId}::uuid,
           ${message.contactId}::uuid, ${message.pairId}::uuid, ${`unsubscribe:${target.messageId}`},
           ${JSON.stringify({ source })}::jsonb, now()
    FROM s`;
}

/** "alice@example.com" → "a***@example.com" for the confirmation page. */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}
