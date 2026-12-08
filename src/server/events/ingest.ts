import type { EventType, MessageStatus, PrismaClient, SuppressionReason } from "@prisma/client";
import type Redis from "ioredis";
import { logger } from "@/lib/logger";
import type { MtaConfig } from "@/server/mta/client";
import { addUtcDays, formatUtcDay } from "@/server/time";
import { healthVerdict, incrementHealth, pausePair, readHealth, type HealthCounts } from "./health";
import { mapKumoRecord, type MappedRecord } from "./kumo-records";

export interface IngestDeps {
  db: PrismaClient;
  redis: Redis;
  mta: MtaConfig | null;
  now?: () => Date;
}

export interface IngestResult {
  received: number;
  inserted: number;
  duplicates: number;
  invalid: number;
  ignored: number;
  unmatched: number;
  suppressed: number;
  pairsPaused: string[];
}

interface MessageRef {
  id: string;
  campaignId: string;
  contactId: string;
  pairId: string | null;
  email: string;
}

/** Which statuses each event may move a message out of (no downgrades: DELIVERED never → DEFERRED). */
const TRANSITIONS: Partial<Record<EventType, { to: MessageStatus; from: MessageStatus[] }>> = {
  DELIVERED: { to: "DELIVERED", from: ["DISPATCHED", "INJECTED", "DEFERRED"] },
  DEFERRED: { to: "DEFERRED", from: ["DISPATCHED", "INJECTED"] },
  BOUNCE_SOFT: { to: "BOUNCED_SOFT", from: ["DISPATCHED", "INJECTED", "DEFERRED", "DELIVERED"] },
  BOUNCE_HARD: {
    to: "BOUNCED_HARD",
    from: ["DISPATCHED", "INJECTED", "DEFERRED", "DELIVERED", "BOUNCED_SOFT"],
  },
};

const SUPPRESS: Partial<Record<EventType, SuppressionReason>> = {
  BOUNCE_HARD: "HARD_BOUNCE",
  COMPLAINT: "COMPLAINT",
};

const HEALTH_FIELD: Partial<Record<EventType, keyof HealthCounts>> = {
  DELIVERED: "delivered",
  DEFERRED: "deferred",
  BOUNCE_SOFT: "bounce_soft",
  BOUNCE_HARD: "bounce_hard",
  COMPLAINT: "complaint",
};

/** 3 soft bounces for the same address within 30 days → suppress (ADR-0003, configurable later). */
export const SOFT_BOUNCE_LIMIT = { count: 3, days: 30 };

/**
 * Turns a batch of KumoMTA log records into events (ADR-0004). Idempotent: an event is
 * inserted at most once (dedupe key), and side effects (message status, suppressions,
 * health counters) are applied only for events that were actually inserted.
 */
export async function processMtaBatch(deps: IngestDeps, records: unknown[]): Promise<IngestResult> {
  const { db, redis } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const result: IngestResult = {
    received: records.length,
    inserted: 0,
    duplicates: 0,
    invalid: 0,
    ignored: 0,
    unmatched: 0,
    suppressed: 0,
    pairsPaused: [],
  };

  const mapped: (MappedRecord & { type: EventType })[] = [];
  for (const raw of records) {
    const m = mapKumoRecord(raw);
    if ("error" in m) result.invalid++;
    else if (m.type === null) result.ignored++;
    else mapped.push({ ...m, type: m.type });
  }
  if (!mapped.length) return result;

  // 1. Resolve the EMS message for each record.
  const byId = new Map(
    (
      await db.message.findMany({
        where: { id: { in: [...new Set(mapped.flatMap((m) => (m.emsId ? [m.emsId] : [])))] } },
        select: { id: true, campaignId: true, contactId: true, pairId: true, email: true },
      })
    ).map((m) => [m.id, m]),
  );
  const pairByBounceDomain = new Map<string, string | null>();
  const resolved: { record: MappedRecord & { type: EventType }; message: MessageRef }[] = [];
  for (const record of mapped) {
    let message: MessageRef | undefined = record.emsId ? byId.get(record.emsId) : undefined;
    if (!message && record.bounceDomain && record.recipient) {
      // OOB DSNs carry no EMS id: match recipient + the pair owning the bounce domain (ADR-0002).
      const domain = record.bounceDomain.replace(/^bounce\./, "");
      if (!pairByBounceDomain.has(domain)) {
        const pair = await db.sendingPair.findFirst({
          where: { domain: { name: domain } },
          select: { id: true },
        });
        pairByBounceDomain.set(domain, pair?.id ?? null);
      }
      const pairId = pairByBounceDomain.get(domain);
      if (pairId) {
        message =
          (await db.message.findFirst({
            where: { email: record.recipient, pairId, injectedAt: { gte: addUtcDays(now, -30) } },
            orderBy: { injectedAt: "desc" },
            select: { id: true, campaignId: true, contactId: true, pairId: true, email: true },
          })) ?? undefined;
      }
    }
    if (message) resolved.push({ record, message });
    else result.unmatched++; // e.g. test sends (not stored as messages)
  }
  if (!resolved.length) return result;

  // 2. Insert events; RETURNING tells us which ones are new.
  const earliest = addUtcDays(now, -55);
  const latest = addUtcDays(now, 1);
  const at = (d: Date) => (d < earliest || d > latest ? now : d).toISOString(); // stay inside partitions
  const inserted = new Set(
    (
      await db.$queryRaw<{ dedupe_key: string }[]>`
        INSERT INTO event (id, occurred_at, type, message_id, campaign_id, contact_id, pair_id, dedupe_key, metadata, created_at)
        SELECT gen_random_uuid(), r.at::timestamptz, r.type::"EventType", r.mid::uuid, r.cid::uuid, r.ctid::uuid,
               r.pid::uuid, r.dk, r.meta::jsonb, now()
        FROM unnest(
          ${resolved.map((x) => at(x.record.occurredAt))}::text[],
          ${resolved.map((x) => x.record.type)}::text[],
          ${resolved.map((x) => x.message.id)}::text[],
          ${resolved.map((x) => x.message.campaignId)}::text[],
          ${resolved.map((x) => x.message.contactId)}::text[],
          ${resolved.map((x) => x.message.pairId)}::text[],
          ${resolved.map((x) => x.record.dedupeKey)}::text[],
          ${resolved.map((x) =>
            JSON.stringify({
              kumo: x.record.kumoType,
              classification: x.record.classification,
              response: x.record.response,
              mtaId: x.record.mtaId,
            }),
          )}::text[]
        ) AS r(at, type, mid, cid, ctid, pid, dk, meta)
        ON CONFLICT (dedupe_key, occurred_at) DO NOTHING
        RETURNING dedupe_key`
    ).map((r) => r.dedupe_key),
  );
  const fresh = resolved.filter((x) => inserted.has(x.record.dedupeKey));
  result.inserted = fresh.length;
  result.duplicates = resolved.length - fresh.length;
  if (!fresh.length) return result;

  // 3. Message status (monotonic) + MTA queue id.
  for (const [type, rule] of Object.entries(TRANSITIONS) as [
    EventType,
    NonNullable<(typeof TRANSITIONS)[EventType]>,
  ][]) {
    const rows = fresh.filter((x) => x.record.type === type);
    if (!rows.length) continue;
    await db.$executeRaw`
      UPDATE message m SET
        status = ${rule.to}::"MessageStatus",
        delivered_at = CASE WHEN ${rule.to} = 'DELIVERED' THEN COALESCE(m.delivered_at, r.at::timestamptz) ELSE m.delivered_at END,
        last_event_at = GREATEST(COALESCE(m.last_event_at, r.at::timestamptz), r.at::timestamptz),
        mta_queue_id = COALESCE(m.mta_queue_id, r.mta)
      FROM unnest(
        ${rows.map((x) => x.message.id)}::text[],
        ${rows.map((x) => x.record.occurredAt.toISOString())}::text[],
        ${rows.map((x) => x.record.mtaId)}::text[]
      ) AS r(id, at, mta)
      WHERE m.id = r.id::uuid AND m.status = ANY(${rule.from}::"MessageStatus"[])`;
  }

  // 4. Global suppressions: hard bounces and complaints immediately, repeated soft bounces.
  const suppress = new Map<
    string,
    { reason: SuppressionReason; campaignId: string; messageId: string; source: string }
  >();
  for (const { record, message } of fresh) {
    const reason = SUPPRESS[record.type];
    if (reason && !suppress.has(message.email)) {
      suppress.set(message.email, {
        reason,
        campaignId: message.campaignId,
        messageId: message.id,
        source: `kumo:${record.kumoType}`,
      });
    }
  }
  const softContacts = [
    ...new Set(
      fresh.filter((x) => x.record.type === "BOUNCE_SOFT").map((x) => x.message.contactId),
    ),
  ];
  if (softContacts.length) {
    const repeat = await db.$queryRaw<{ email: string; campaign_id: string; id: string }[]>`
      SELECT DISTINCT ON (m.email) m.email, m.campaign_id, m.id FROM message m
      WHERE m.contact_id = ANY(${softContacts}::uuid[]) AND m.status = 'BOUNCED_SOFT'
        AND m.created_at >= ${addUtcDays(now, -SOFT_BOUNCE_LIMIT.days)}
        AND (SELECT count(*) FROM message x WHERE x.contact_id = m.contact_id AND x.status = 'BOUNCED_SOFT'
             AND x.created_at >= ${addUtcDays(now, -SOFT_BOUNCE_LIMIT.days)}) >= ${SOFT_BOUNCE_LIMIT.count}
      ORDER BY m.email, m.created_at DESC`;
    for (const r of repeat) {
      if (!suppress.has(r.email)) {
        suppress.set(r.email, {
          reason: "SOFT_BOUNCE_LIMIT",
          campaignId: r.campaign_id,
          messageId: r.id,
          source: "soft-bounce-limit",
        });
      }
    }
  }
  if (suppress.size) {
    const rows = [...suppress.entries()];
    const added = await db.$executeRaw`
      INSERT INTO suppression (email, reason, source, campaign_id, message_id, created_at)
      SELECT r.email, r.reason::"SuppressionReason", r.source, r.cid::uuid, r.mid::uuid, now()
      FROM unnest(
        ${rows.map(([email]) => email)}::text[],
        ${rows.map(([, v]) => v.reason)}::text[],
        ${rows.map(([, v]) => v.source)}::text[],
        ${rows.map(([, v]) => v.campaignId)}::text[],
        ${rows.map(([, v]) => v.messageId)}::text[]
      ) AS r(email, reason, source, cid, mid)
      ON CONFLICT (email) DO NOTHING`;
    result.suppressed = added;
  }

  // 5. Live pair health → automatic pause above EMS-PLAN §14 thresholds.
  const day = formatUtcDay(now);
  const increments = new Map<string, Partial<HealthCounts>>();
  for (const { record, message } of fresh) {
    const field = HEALTH_FIELD[record.type];
    if (!field || !message.pairId) continue;
    const counts = increments.get(message.pairId) ?? {};
    counts[field] = (counts[field] ?? 0) + 1;
    increments.set(message.pairId, counts);
  }
  await incrementHealth(redis, day, increments);
  for (const pairId of increments.keys()) {
    const verdict = healthVerdict(await readHealth(redis, day, pairId));
    if (verdict && (await pausePair({ db, mta: deps.mta, redis }, pairId, verdict)))
      result.pairsPaused.push(pairId);
  }

  if (result.invalid || result.unmatched) {
    logger.info("mta batch processed with skips", { ...result });
  }
  return result;
}
