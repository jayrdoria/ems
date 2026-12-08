import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { logger } from "@/lib/logger";
import { buildMessage, trackingBaseUrl } from "@/server/mail/build";
import { MtaError, type InjectInput } from "@/server/mta/client";
import { release } from "./capacity";
import type { InjectJob } from "./dispatcher";
import { compiledFor } from "./plan";
import { shouldStop } from "./stop-flags";

export interface InjectDeps {
  db: PrismaClient;
  redis: Redis;
  inject: (input: InjectInput) => Promise<void>;
  tokenSecret: string;
  /** TRACKING_BASE_URL, may contain {domain} (D-12). */
  trackingBase: string;
  now?: () => Date;
}

export interface InjectResult {
  injected: number;
  skipped: number;
  failed: number;
  requeued: number;
  stopReason: string | null;
}

/** Thrown to make BullMQ retry the job; already-injected messages are never re-sent. */
export class RetryableInjectError extends Error {
  override name = "RetryableInjectError";
}

/**
 * Builds and injects each DISPATCHED message of the job, one request per message (D10 B).
 * Before every message it re-checks the kill switch and campaign pause/cancel flags, so a stop
 * takes effect within one job. Suppression is re-checked at inject time (an unsubscribe since
 * dispatch must win).
 */
export async function processInjectJob(deps: InjectDeps, job: InjectJob): Promise<InjectResult> {
  const { db, redis } = deps;
  const now = deps.now ?? (() => new Date());
  const result: InjectResult = {
    injected: 0,
    skipped: 0,
    failed: 0,
    requeued: 0,
    stopReason: null,
  };

  const messages = await db.message.findMany({
    where: { id: { in: job.messageIds }, status: "DISPATCHED", pairId: job.pairId },
    include: { contact: { select: { firstName: true, lastName: true } } },
    orderBy: { id: "asc" },
  });
  if (!messages.length) return result;

  const campaign = await db.campaign.findUniqueOrThrow({
    where: { id: job.campaignId },
    include: { brand: true, template: { include: { brand: true } } },
  });
  const pair = await db.sendingPair.findUniqueOrThrow({
    where: { id: job.pairId },
    include: { domain: true },
  });
  const compiled = compiledFor(campaign.template);
  const base = trackingBaseUrl(deps.trackingBase, pair.domain.name);

  const suppressed = new Set(
    (
      await db.suppression.findMany({
        where: { email: { in: messages.map((m) => m.email) } },
        select: { email: true },
      })
    ).map((s) => s.email),
  );

  const injected: { id: string; contactId: string; at: Date }[] = [];
  const toRequeue: string[] = [];
  let pendingError: unknown = null;

  for (const [index, message] of messages.entries()) {
    const stop = await shouldStop(redis, campaign.id);
    if (stop) {
      result.stopReason = stop;
      toRequeue.push(...messages.slice(index).map((m) => m.id));
      break;
    }
    if (suppressed.has(message.email)) {
      await db.message.update({
        where: { id: message.id },
        data: { status: "SKIPPED", skipReason: "suppressed", pairId: null },
      });
      await release(redis, job.day, job.pairId, 1);
      result.skipped++;
      continue;
    }
    try {
      const built = await buildMessage(compiled, {
        messageId: message.id,
        campaign: {
          id: campaign.id,
          subject: campaign.subject,
          preheader: campaign.preheader,
          trackOpens: campaign.trackOpens,
          trackClicks: campaign.trackClicks,
        },
        brand: {
          slug: campaign.brand.slug,
          name: campaign.brand.name,
          fromName: campaign.brand.fromName,
          fromLocalPart: campaign.brand.fromLocalPart,
          replyTo: campaign.brand.replyTo,
          postalAddress: campaign.brand.postalAddress,
        },
        pair: { number: pair.number, domain: pair.domain.name, hostname: pair.hostname },
        contact: {
          email: message.email,
          firstName: message.contact.firstName,
          lastName: message.contact.lastName,
        },
        trackingBaseUrl: base,
        tokenSecret: deps.tokenSecret,
        now: now(),
      });
      await deps.inject({
        envelopeFrom: built.envelope.from,
        to: message.email,
        raw: built.raw,
        emsId: message.id,
      });
      injected.push({ id: message.id, contactId: message.contactId, at: now() });
    } catch (error) {
      if (error instanceof MtaError && error.retryable) {
        pendingError = error; // keep the rest DISPATCHED; the retried job continues from here
        break;
      }
      const reason = error instanceof Error ? error.message.slice(0, 300) : "unknown error";
      await db.message.update({
        where: { id: message.id },
        data: { status: "FAILED", skipReason: reason },
      });
      await release(redis, job.day, job.pairId, 1);
      result.failed++;
      logger.warn("message injection failed permanently", { messageId: message.id, reason });
    }
  }

  if (injected.length) {
    const at = now();
    await db.$transaction([
      db.$executeRaw`
        UPDATE message SET status = 'INJECTED', injected_at = ${at}, last_event_at = ${at}
        WHERE id = ANY(${injected.map((m) => m.id)}::uuid[]) AND status = 'DISPATCHED'`,
      db.event.createMany({
        data: injected.map((m) => ({
          id: randomUUID(),
          occurredAt: m.at,
          type: "INJECTED" as const,
          messageId: m.id,
          campaignId: campaign.id,
          contactId: m.contactId,
          pairId: job.pairId,
          dedupeKey: `injected:${m.id}`,
        })),
        skipDuplicates: true,
      }),
    ]);
    result.injected = injected.length;
  }

  if (toRequeue.length) {
    const requeued = await db.$executeRaw`
      UPDATE message SET status = 'QUEUED', pair_id = NULL
      WHERE id = ANY(${toRequeue}::uuid[]) AND status = 'DISPATCHED'`;
    await release(redis, job.day, job.pairId, requeued);
    result.requeued = requeued;
  }

  if (pendingError)
    throw new RetryableInjectError(
      pendingError instanceof Error ? pendingError.message : "MTA unavailable",
    );
  return result;
}

/**
 * After the last retry of a job failed: give its still-DISPATCHED messages back to the
 * dispatcher (and their capacity back to the day), so nothing is stuck or lost.
 */
export async function requeueAbandoned(
  db: PrismaClient,
  redis: Redis,
  job: InjectJob,
): Promise<number> {
  const requeued = await db.$executeRaw`
    UPDATE message SET status = 'QUEUED', pair_id = NULL
    WHERE id = ANY(${job.messageIds}::uuid[]) AND status = 'DISPATCHED' AND pair_id = ${job.pairId}::uuid`;
  await release(redis, job.day, job.pairId, requeued);
  return requeued;
}
