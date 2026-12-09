# Load test results (phase 14)

**Target:** a 300k-recipient campaign completes well inside a 4-hour window, aiming for under 1 hour,
with bounded queue depth.
**Result:** 300,000 / 300,000 delivered end to end in **14 min 47 s** with the production path (D10-B).

## Setup

|            |                                                                                                                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Machine    | AMD Ryzen 7 5700X (8 cores / 16 threads), 16 GB RAM, Windows 11                                                                                                                                                              |
| Docker     | Docker Desktop 29.5 on WSL2 (kernel 6.6), VM limit 16 CPUs / 7.7 GiB                                                                                                                                                         |
| Stack      | the dev Compose stack: Next.js **dev** server, 1 worker (`INJECT_CONCURRENCY=16`, 50 messages per job), Postgres 16, Redis 7, KumoMTA `2026.09.29-b90d8bc1` with 4 active pairs, DKIM signing on, smart host → mock receiver |
| Message    | ~2 KB HTML with merge tags, 1 tracked link, open pixel, unsubscribe link, text part                                                                                                                                          |
| Recipients | `load-<n>-<tag>@load.example.com` (the mock receiver accepts them without copying to Mailpit)                                                                                                                                |
| Command    | `docker compose exec app pnpm load-test --recipients 300000 [--mode a] --reset-health`                                                                                                                                       |

Raw results: `tests/load/results/*.json`. Windows Docker I/O is slower than a Linux VPS, so these
numbers are conservative.

## D10-B (production path): EMS builds each message, one inject request per message

| Metric                                                                        | Value                                                                                           |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| End to end (schedule → all 300k `DELIVERED` in EMS, via the Kumo log webhook) | **887 s (14.8 min), ~338 msg/s**                                                                |
| Planning (300k `message` rows)                                                | ~30 s                                                                                           |
| Peak inject queue                                                             | 3,966 jobs (~198k messages dispatched ahead; bounded by 5,000 per dispatcher tick and the caps) |
| Peak MTA-events queue                                                         | 6 batches (event ingestion kept up the whole time)                                              |
| Postgres                                                                      | peak 5 active connections, ≤ 167 commits/s, avg 20% of a core                                   |
| Redis                                                                         | avg 6% of a core                                                                                |
| EMS worker                                                                    | avg 93% (about one core)                                                                        |
| EMS app (webhook + API)                                                       | avg 66%                                                                                         |
| KumoMTA                                                                       | **avg 1,117% (about 11 of 16 cores)**: DKIM signing + SMTP, the bottleneck                      |

## D10-A prototype: KumoMTA templating, 500 recipients per inject request

| Metric                                      | Value                                       |
| ------------------------------------------- | ------------------------------------------- |
| Injection + acceptance by the mock receiver | **478 s (8 min), ~628 msg/s**, 600 requests |
| KumoMTA                                     | peak ~1,195% (same saturation)              |
| EMS worker / Postgres                       | idle (A bypasses EMS entirely)              |

The prototype measures the MTA path only: no EMS `message` rows, no per-recipient tracking
tokens, no suppression re-check at inject time, no EMS message IDs for correlation. Adding those
back to A would cost part of its advantage.

## Decision (D10)

**Keep B.** The plan's rule was to switch to A only if B misses the target or A is clearly better.
B finishes 300k in under 15 minutes, 4× inside the 1-hour target. A is ~1.9× faster on raw
injection, but both are limited by KumoMTA's CPU, and in production the real limit is the
warmup caps (1,500/day per pair at the start), not throughput. B keeps all message logic
(headers, tokens, suppression re-check, IDs) in one tested place, with no template-injection risk
in the MTA.

Revisit only if production sending ever needs more than ~1M messages/hour per MTA host.

## Notes for production sizing

- KumoMTA needs the CPU: give the MTA host most of its cores. DKIM with 2048-bit RSA is the
  main cost. EMS itself (app + worker + Postgres + Redis) used about 2 cores at 338 msg/s.
- Real delivery to Gmail/Outlook adds network latency and per-provider throttling, which KumoMTA
  handles with its shaping rules. Measure again after phase 10 with small real volumes.
- During the first run the safety net fired as designed: synthetic complaints from earlier smoke
  tests pushed a pair over 0.2% once volume rose, EMS auto-paused it, and KumoMTA suspended its
  queue. `--reset-health` clears today's live health counters on the dev stack before a run, and
  refuses in production.
