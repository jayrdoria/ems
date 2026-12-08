import type { EventType } from "@prisma/client";
import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Maps KumoMTA log records to EMS events (ADR-0003). Only the fields we use are validated;
 * unknown fields pass through untouched.
 */
const recordSchema = z
  .object({
    type: z.string(),
    id: z.string().min(1).max(64),
    recipient: z.union([z.string(), z.array(z.string())]).optional(),
    queue: z.string().optional(),
    timestamp: z.number().int().positive(),
    num_attempts: z.number().int().nonnegative().optional(),
    bounce_classification: z.string().optional(),
    response: z
      .object({ code: z.number().optional(), content: z.string().optional() })
      .passthrough()
      .optional(),
    meta: z.record(z.unknown()).optional(),
    headers: z.record(z.unknown()).optional(),
    feedback_report: z
      .object({
        original_rcpto_to: z.array(z.string()).nullable().optional(),
        supplemental_trace: z.record(z.unknown()).nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();
export type KumoRecord = z.infer<typeof recordSchema>;

/** Classifications that mean the address is bad (→ hard bounce → global suppression). */
export const HARD_BOUNCE_CLASSES = new Set(["InvalidRecipient", "BadDomain", "InactiveMailbox"]);

export interface MappedRecord {
  type: EventType | null; // null = no event (e.g. AdminBounce: we cancelled it ourselves)
  kumoType: string;
  emsId: string | null;
  recipient: string;
  /** OOB only: the return-path domain the report came to, e.g. "bounce.sender1.test". */
  bounceDomain: string | null;
  occurredAt: Date;
  dedupeKey: string;
  classification: string | null;
  response: string | null;
  mtaId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asUuid(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

function headerValue(headers: Record<string, unknown> | undefined, name: string): unknown {
  if (!headers) return undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : headers[key];
}

function emsIdOf(record: KumoRecord): string | null {
  const extra = record.meta?.extra as { ems_id?: unknown } | undefined;
  const trace = record.feedback_report?.supplemental_trace as
    { extra?: { ems_id?: unknown } } | undefined;
  return (
    asUuid(extra?.ems_id) ??
    asUuid(headerValue(record.headers, "X-EMS-ID")) ??
    asUuid(trace?.extra?.ems_id)
  );
}

function eventType(record: KumoRecord): EventType | null {
  const hard = HARD_BOUNCE_CLASSES.has(record.bounce_classification ?? "");
  switch (record.type) {
    case "Delivery":
      return "DELIVERED";
    case "TransientFailure":
      return "DEFERRED";
    case "Bounce":
    case "OOB":
      return hard ? "BOUNCE_HARD" : "BOUNCE_SOFT";
    case "Expiration":
      return "BOUNCE_SOFT"; // retries exhausted
    case "Feedback":
      return "COMPLAINT";
    default:
      return null; // AdminBounce, Reception, … : no recipient-side event
  }
}

export function mapKumoRecord(raw: unknown): MappedRecord | { error: string } {
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "invalid record" };
  const record = parsed.data;
  const firstRecipient = Array.isArray(record.recipient) ? record.recipient[0] : record.recipient;
  const trace = record.feedback_report?.supplemental_trace as { recipient?: unknown } | undefined;
  const recipient =
    (record.type === "Feedback"
      ? typeof trace?.recipient === "string"
        ? trace.recipient
        : record.feedback_report?.original_rcpto_to?.[0]
      : firstRecipient
    )?.toLowerCase() ?? "";

  return {
    type: eventType(record),
    kumoType: record.type,
    emsId: emsIdOf(record),
    recipient,
    bounceDomain: record.type === "OOB" ? (record.queue ?? null) : null,
    occurredAt: new Date(record.timestamp * 1000),
    dedupeKey: createHash("sha256")
      .update(
        [record.type, record.id, recipient, record.num_attempts ?? 0, record.timestamp].join("|"),
      )
      .digest("hex"),
    classification: record.bounce_classification ?? null,
    response: record.response?.content?.slice(0, 500) ?? null,
    mtaId: record.id,
  };
}
