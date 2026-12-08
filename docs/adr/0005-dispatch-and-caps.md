# ADR-0005: Dispatch rule and send caps

- Status: accepted
- Date: 2026-12-02

## Context

Recipients must be spread over active pairs without exceeding any pair's warmup cap or the global daily cap (EMS-PLAN §3.4, §13), and the From domain must align with the pair (DMARC).

## Decision

- **Brand ↔ pair:** `SendingPair.brandId` is optional. A campaign uses pairs of its brand plus shared pairs (`brandId = null`). Assumption until OQ-7/OQ-8 are answered.
- **From address:** `<brand from-name> <<local-part>@<pairdomain>>`; the local part is configured per brand (OQ-8).
- **Sticky assignment:** weighted rendezvous hashing of `contactId` over eligible pairs; weight = remaining capacity today. The first pair in hash order with capacity wins.
- **Caps:** Redis counters `cap:pair:{id}:{yyyy-mm-dd}` and `cap:global:{yyyy-mm-dd}`, reserved atomically (Lua script: check + INCRBY) in batch-sized chunks before injection, released on inject failure. Day boundary UTC.
- **Daily cap source:** `min(WarmupStage.dailyCap for the pair's current day, SendingPair.capOverride)`. A paused pair has capacity 0.
- **Overflow:** recipients without capacity stay `QUEUED`; the dispatcher re-runs at the next send-window opening.
- **Batching:** injector jobs carry up to 100 recipients for one (campaign, pair). Workers run N jobs in parallel (start N = 8, tuned in phase 14).
- **Order of checks at inject time:** kill switch → campaign status → pair status → suppression → cap reservation → inject.

## Consequences

- A recipient keeps the same From domain across campaigns unless pairs change, which helps reputation.
- Adding a pair moves only about 1/N of recipients (rendezvous hashing property).
