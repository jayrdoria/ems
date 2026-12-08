# EMS architecture

Status: draft for the local build (ticket `2026-12-02-ems-local-build`). Source of requirements: `EMS-PLAN.md`.
KumoMTA facts below were checked against `kumod 2026.09.29-b90d8bc1` (image + shipped `policy-extras`) and the upstream source/docs on 2026-12-02. Items marked **verify in phase 7** are documented but not yet exercised.

## 1. Topology

```
 Admin / operator (browser, Google SSO)
        │ HTTPS
        ▼
 ┌──────────────────────── app host (1 server, deployment domain) ────────────────────────┐
 │  Next.js app  (UI + /api/v1 + public tracking/unsubscribe + MTA webhook)               │
 │      │                         │                                                       │
 │      ├── PostgreSQL 16  ◄──────┤  (contacts, campaigns, messages, events partitioned)  │
 │      │                         │                                                       │
 │      └── Redis 7 (BullMQ queues, rate limits, cap counters, kill switch flag)          │
 │              │                                                                         │
 │  workers (same image, own service): import · dispatch · inject · events · rollup       │
 └──────────────┼─────────────────────────────────────────────────────────────▲───────────┘
                │ POST /api/inject/v1 (HTTPS + Basic auth, IP allowlist)       │ log-hook POST
                ▼                                                              │ (signed, batched)
 ┌──── 10 sending servers: KumoMTA node per pair (1 IP + 1 domain) ────────────┴───────────┐
 │  tenant = pair → egress pool (1 source: IP + EHLO mailN.<domain>) · DKIM per domain     │
 │  bounce.<domain> MX → node: OOB DSN parsing (log_oob) + ARF parsing (log_arf)           │
 └──────────────┬──────────────────────────────────────────────────────────────────────────┘
                ▼ SMTP :25
            Recipients (Gmail / Outlook / Yahoo …)
                │ open pixel / click / unsubscribe (HTTPS)
                ▼
         track.<sendingdomain>  →  app host (D-12)
```

Local (`docker compose`): `app`, `worker`, `postgres`, `redis`, `mailpit`, `kumomta` (one container, 2 egress sources standing in for 2 pairs), `mock-receiver` (SMTP sink that returns accept / hard bounce / soft bounce / defer / complaint by address pattern). Kumo routes all mail to the mock receiver or Mailpit via `routing_domain`, with `enable_tls = "OpportunisticInsecure"`.

## 2. Requirement → component map

| Requirement (EMS-PLAN)                                               | Component                                                        | Phase     |
| -------------------------------------------------------------------- | ---------------------------------------------------------------- | --------- |
| CSV import, mapping, dedupe, consent fields (§10)                    | `workers/import` + `/api/v1/imports`                             | 5         |
| Global suppression, checked before every send (D-7)                  | `Suppression` table, checked at enqueue **and** at inject        | 2, 8      |
| Mailcraft HTML intake, sanitize, plain text (D-6, §11)               | `src/server/mail/*` + `/api/v1/templates`                        | 6         |
| Authenticated From aligned with pair domain (§3.2)                   | Pair-level From domain; DKIM in Kumo per domain                  | 6, 7      |
| One-click unsubscribe (RFC 8058) + visible link                      | `List-Unsubscribe(-Post)` headers + `/u/[token]` + POST endpoint | 6, 9      |
| Signed, expiring tracking tokens                                     | `src/server/mail/tokens.ts` (HMAC, `TOKEN_SIGNING_SECRET`)       | 6         |
| Opens (directional), clicks (bot-filtered) (D-10)                    | `/api/v1/t/o`, `/api/v1/t/c`, bot heuristics                     | 9         |
| Bounces / deferrals / complaints                                     | Kumo log hook → `/api/v1/webhooks/mta` → `Event`                 | 7, 9      |
| Warmup caps per pair, staged activation (§3.4)                       | `WarmupPlan/Stage`, dispatcher cap counters                      | 2, 8, 10  |
| Auto-pause on thresholds (§14)                                       | events worker + Kumo suspend API (tenant = pair)                 | 9         |
| Kill switch, approval for large campaigns (D6)                       | Redis flag + `AppSetting`; Kumo `suspend` everything             | 8, 12     |
| Dashboard metrics (opens, clicks, bounces, unsubscribes, complaints) | rollup tables + `/api/v1/stats`                                  | 3, 10, 12 |
| 300k/day with headroom (§3.1, R-7)                                   | batched parallel injection, Kumo shaping                         | 8, 14     |
| Disk limits on app host (99 GB)                                      | monthly `Event` partitions + rollups + retention                 | 2, 3      |
| Roles Admin/Operator, audit log (D-8)                                | Auth.js + `User.role` + `AuditLog`                               | 4         |
| No secrets in repo; env validation                                   | `.env` + `src/lib/env.ts`                                        | 0         |

## 3. Kumo integration contract (summary — see ADR-0001)

- **Injection:** `POST /api/inject/v1`. One request per _(campaign, pair, batch)_; `envelope_sender` = `bounces@bounce.<pairdomain>`; one recipient per message.
- **Routing:** header `X-Tenant: pair-<n>` → `queue.lua` helper maps tenant → `egress_pool` (one source per pool). `X-Campaign: <campaignId>` sets Kumo's campaign. Both headers are stripped before sending (`remove_*_header = true`).
- **Correlation:** EMS `Message.id` travels as per-recipient `metadata` (→ Kumo meta `extra`) **and** as header `X-EMS-ID` (opaque, signed). The log hook captures both. For ARF, Kumo's supplemental trace header (`X-KumoRef`) is parsed back automatically.
- **Events:** custom log hook (`log_hooks:new` with `batch_size`), POSTing JSON batches to the app with an auth header. 2xx = done, non-2xx = Kumo retries (1m → 20m backoff).
- **Control:** `POST /api/admin/suspend/v1` with `tenant` (pause a pair), `campaign` (pause a campaign) or nothing (everything = kill switch), with a duration. Admin bounce API for cancel.
- **Auth to Kumo HTTP:** `trusted_hosts` (CIDR) + `http_server_validate_auth_basic` (credentials from env). In production also TLS and a firewall allowlist for the app host IP.

## 4. Dispatch rule (see ADR-0005)

1. A campaign targets one brand and one list. Eligible pairs: `status = ACTIVE` and (`brandId = campaign.brandId` or shared).
2. Each recipient gets a **sticky pair**: weighted rendezvous hash of `contactId` over eligible pairs (weight = today's remaining capacity). Sticky keeps one recipient on one From domain across campaigns.
3. Capacity per pair per day = `min(warmup cap for the pair's current day, manual override)`. Reserved atomically in Redis (`cap:{pair}:{yyyy-mm-dd}`) before injection; released if injection fails. Global `GLOBAL_DAILY_SEND_CAP` checked the same way.
4. If the sticky pair has no capacity left today, fall through to the next pair in the hash order; if none has capacity, the recipient stays `QUEUED` and the campaign resumes on the next send day inside its send window.
5. Suppression is re-checked at inject time (an unsubscribe between enqueue and send must win).
6. Day boundary: UTC (assumption — adjust if management wants Malta time).

## 5. Bounces and feedback (see ADR-0003)

- **Synchronous** (during SMTP): Kumo `Bounce` / `TransientFailure` / `Expiration` records with `bounce_classification`.
- **Asynchronous DSN:** `bounce.<pairdomain>` MX → the pair's Kumo node; listener domain with `log_oob = "LogThenDrop"` → `OOB` record. No VERP needed: Kumo parses RFC 3464 and the original recipient/message id.
- **Complaints (ARF):** same listener domain with `log_arf = "LogThenDrop"` → `Feedback` record with `feedback_report` and the decoded `X-KumoRef`.
- **Hard vs soft:** hard = `InvalidRecipient`, `BadDomain`, `InactiveMailbox` (→ global suppression). Everything else is soft. Complaints always suppress.

## 6. Event ingestion and storage (see ADR-0004, ADR-0006)

- Webhook verifies auth, Zod-validates each record, writes the raw batch to a Redis stream / BullMQ job and returns 2xx fast. The `events` worker maps records to `Event` rows in bulk.
- Idempotency key: `sha256(type | kumo id | recipient | num_attempts | timestamp)`, unique together with `occurred_at` (the partition key). A duplicate delivery from Kumo is a no-op.
- Tracking events (open, click, unsubscribe) are written by the public endpoints through the same worker path.
- `Event` is range-partitioned by month on `occurred_at`. Raw events kept 60 days (configurable), then the partition is dropped. Daily rollups (`*_daily` tables) are written before a partition can be dropped, and all dashboard queries read rollups plus "today" from raw.

## 7. Environments

|                               | Local                                                 | Production (EMS-PLAN phase 10)                                                           |
| ----------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| App, workers, Postgres, Redis | Compose on the dev machine                            | app host (TBD: .40 is unavailable — one of .30–.39 or a separate VPS) behind Nginx + TLS |
| MTA                           | 1 Kumo container, 2 sources, delivers to mock/Mailpit | 1 Kumo node per sending server (.30–.39)                                                 |
| DNS / PTR / DKIM              | test keys, `.test` domains                            | real domains (OQ-1)                                                                      |
| Inbound bounces/FBL           | mock receiver posts synthetic DSN/ARF to Kumo         | `bounce.<domain>` MX → node                                                              |
