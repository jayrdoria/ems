# ADR-0004: Event ingestion pipeline

- Status: accepted
- Date: 2026-12-02

## Context

About 1M events/day at full volume (sends, deliveries, opens, clicks, bounces). Kumo retries webhook batches on any non-2xx, so the endpoint must be fast and idempotent.

## Decision

- `POST /api/v1/webhooks/mta`: authenticate (ADR-0001 §5), rate-limit, size-limit, Zod-validate the batch envelope, push the raw batch to BullMQ queue `events`, return `202`. No DB writes in the request.
- Records that fail Zod validation are logged and counted, never retried (return 2xx for the batch, so Kumo does not loop on poison records).
- `workers/events`: maps Kumo record → EMS event type (ADR-0003), resolves `Message` via `ems_id`, bulk-inserts with `ON CONFLICT DO NOTHING` on the idempotency key, updates `Message.status`, writes suppressions, and increments live counters in Redis for threshold checks.
- Idempotency key: `sha256(type | kumo id | recipient | num_attempts | timestamp)`, unique with `occurred_at`.
- Public tracking endpoints (open/click/unsubscribe) enqueue to the same worker. Unsubscribe also writes the suppression **synchronously** before responding (it must win over any in-flight send).

## Consequences

- Webhook latency stays low under bursts; Redis absorbs spikes.
- If the worker is down, events queue in Redis (AOF on), not lost.
