# ADR-0006: Event storage — monthly partitions, rollups, retention

- Status: accepted (ticket decision D3)
- Date: 2026-12-02

## Context

About 30M raw events/month on a 99 GB app-host disk (EMS-PLAN §2.1, §3 phase 3). Deleting rows in bulk leaves dead tuples and does not reliably return space.

## Decision

- `event` is a PostgreSQL range-partitioned table on `occurred_at`, one partition per calendar month (UTC). Prisma models the parent table; partitions are created by a custom SQL migration plus a maintenance job that keeps the next 2 months ahead.
- Primary key `(id, occurred_at)`; idempotency unique index `(dedupe_key, occurred_at)` (partition key must be part of every unique index).
- Rollups: `campaign_stats_daily`, `pair_stats_daily`, `brand_stats_daily` (counts per event type; unique opens/clicks; bot-flagged counts separate). Written nightly and on demand for "today".
- Retention: raw partitions older than `EVENT_RETENTION_DAYS` (default 60) are detached and dropped only after their rollups are verified present.
- `Message` rows are kept for `MESSAGE_RETENTION_MONTHS` (default 13; needed for suppression history and audits), then deleted by `created_at` in batches of 10k (`message_created_at_idx`). Suppressions are not touched. Jobs: `pnpm job rollup | partitions | retention` (scheduled by the worker service from phase 5).

## Consequences

- Dropping a month is instant and frees disk.
- Dashboard reads never scan raw events beyond the current day.
- Prisma migrate must ignore the partitions. Implemented by putting every partition in the `event_partitions` schema (Prisma only introspects `public`). Verified 2026-12-08: `prisma migrate diff` live DB vs schema is empty and `migrate dev` generates an empty migration. Partitions are created by the SQL function `ensure_event_partitions(from_month, to_month)` (idempotent).
- There is no DEFAULT partition on purpose: an event outside the created range fails loudly instead of landing in a partition that later blocks `CREATE TABLE … PARTITION OF`. The maintenance job keeps 2 months ahead.

## Appendix: phase 3 performance check (2026-12-08)

Dataset: `pnpm db:seed -- --size large` → 300,000 contacts, 12 campaigns × 31,500 = 378,000 messages, 1,012,540 events over 50 days; `VACUUM ANALYZE` after load. Dev machine, Docker Desktop (WSL2), Postgres 16 default config.

`getCampaignSummary` on a 31,500-recipient campaign (`scripts/bench-campaign-summary.ts`): **cold 22.5 ms, warm avg 8.2 ms** (target < 1 s).

| Query                                | Plan                                                                                | Execution |
| ------------------------------------ | ----------------------------------------------------------------------------------- | --------- |
| Message status + unique opens/clicks | Bitmap index scan `message_campaign_id_status_idx` (31,500 rows) + HashAggregate    | 7.3 ms    |
| Past days from `daily_stat`          | Index scan `daily_stat_pkey` (6 rows)                                               | 0.09 ms   |
| Today's raw events                   | Partition pruning (3 of 6 partitions removed), index-only scan on the current month | 0.24 ms   |

Seed load time for the full dataset: 95 s, including rollups for 50 days.

## Update 2026-12-10 (production retention)

The app server keeps its 99 GB disk. Measured on the dev data: ≈0.5 KB per message row and ≈0.4 KB
per event row including indexes. Production uses `EVENT_RETENTION_DAYS=30` (whole monthly partitions
are dropped, so up to ~2 months are on disk) and `MESSAGE_RETENTION_MONTHS=6`: ≈50–60 GB at
300k/day, leaving room for KumoMTA's spool, logs (pruned after 7 days) and images. Daily rollups are
kept forever. Before message rows are deleted, each campaign's status counts and unique
opens/clicks are frozen on `campaign.message_stats`, so old campaign pages keep their numbers.
