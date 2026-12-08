import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** Kumo signs `timestamp + "." + body`; older or future-dated requests are refused (replay window). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;
export const MAX_RECORDS_PER_BATCH = 1_000;

export type SignatureCheck = "ok" | "missing" | "malformed" | "stale" | "mismatch";

export function signWebhook(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export function verifyWebhookSignature(
  secret: string,
  headers: { timestamp: string | null; signature: string | null },
  body: string,
  now = new Date(),
): SignatureCheck {
  const { timestamp, signature } = headers;
  if (!timestamp || !signature) return "missing";
  if (!/^\d{1,12}$/.test(timestamp) || !/^v1=[0-9a-f]{64}$/.test(signature)) return "malformed";
  if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS)
    return "stale";
  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given) ? "ok" : "mismatch";
}

/**
 * Only the batch envelope is validated here; each record is validated (and bad ones counted,
 * never retried) by the events worker (ADR-0004).
 */
export const logRecordBatchSchema = z
  .array(z.object({ type: z.string().min(1).max(40) }).passthrough())
  .min(1)
  .max(MAX_RECORDS_PER_BATCH);
