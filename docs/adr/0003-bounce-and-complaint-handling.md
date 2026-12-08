# ADR-0003: Bounce and complaint handling

- Status: accepted
- Date: 2026-12-02

## Context

EMS-PLAN phase 2 asks for a dedicated bounce/return-path domain "with MX to the MTA, VERP or equivalent", and hard bounces/complaints must suppress globally (D-7).

## Decision

- Return path per pair: `bounces@bounce.<pairdomain>`, MX → that pair's Kumo node. SPF for `bounce.<pairdomain>` authorizes the pair IP (aligned return path).
- **Kumo OOB parsing instead of VERP** (the "equivalent"): listener domain `bounce.<pairdomain>` with `log_oob = 'LogThenDrop'`, `log_arf = 'LogThenDrop'`. Kumo parses RFC 3464 DSNs and RFC 5965 ARF and emits `OOB` / `Feedback` log records.
- Classification (from Kumo `bounce_classification`):
  - **Hard** → `bounce_hard` event + global suppression: `InvalidRecipient`, `BadDomain`, `InactiveMailbox`.
  - **Soft** → `bounce_soft`: every other category on a `Bounce`/`OOB` record.
  - `TransientFailure` → `deferred`. `Expiration` → `bounce_soft` (gave up after retries).
  - `Feedback` → `complaint` + global suppression, always.
- Three soft bounces for the same contact within 30 days → suppress (assumption, configurable).
- Local: the mock receiver returns 5xx/4xx inline for `bounce-hard@` / `bounce-soft@` / `defer@`, and for `complain@` it accepts and then submits a synthetic ARF report to Kumo's listener so the full path is tested.

## Consequences

- No per-recipient envelope sender is needed, which keeps batch injection possible.
- The thresholds in EMS-PLAN §14 (pause above 0.2% complaints, ~2% hard bounces) are evaluated on these event types.
