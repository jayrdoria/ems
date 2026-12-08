# ADR-0002: Message identity and event correlation

- Status: accepted
- Date: 2026-12-02

## Context

Every Kumo event and every tracking hit must map back to exactly one EMS `Message` (campaign × contact). Kumo assigns its own spool id per message, which the EMS only learns after injection, and OOB/ARF reports arrive days later from third parties.

## Decision

- EMS creates `Message.id` (UUIDv7, time-sortable) **before** injection.
- It travels three ways:
  1. Per-recipient `metadata: { ems_id }` in the inject request → Kumo meta `extra` → log hook `meta`.
  2. Header `X-EMS-ID: <ems_id>` → log hook `headers` (fallback if meta capture misbehaves).
  3. Kumo supplemental trace header `X-KumoRef` with `include_meta_names = {'tenant', 'campaign'}` → recovered from ARF reports.
- `Message.mtaQueueId` stores Kumo's spool `id` from the first forwarded log record (Delivery/Bounce/TransientFailure; Reception records are not forwarded to the app) for admin lookups.
- OOB (async DSN) records carry no EMS id: they are matched by original recipient + the pair of the bounce domain, to the most recent message (verified in phase 7).
- Tracking/unsubscribe tokens embed `ems_id` and are HMAC-signed (`TOKEN_SIGNING_SECRET`), so public endpoints never accept a guessable id.
- `Message-ID` header: `<{ems_id}@mailN.<pairdomain>>`, unique and aligned with the sending host.

## Consequences

- `X-EMS-ID` is visible to recipients. It is an opaque UUID, not personal data and not a token. Acceptable.
- Correlation does not depend on VERP, so `envelope_sender` can be one fixed bounce address per pair (Kumo's inject API takes one envelope sender per request).
