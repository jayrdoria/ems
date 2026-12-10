# EMS — Local build (EMS-PLAN phases 2–9)
Date: 2026-12-02 · Branch: staging · Status: built

## Goal
- A working local EMS that runs with `docker compose up`: CSV import → template → campaign → KumoMTA → fake inbox → tracked events → dashboard
- It must handle a 300k-recipient campaign locally with headroom, so phase 10 (real infra) only needs DNS, PTR and warmup

## Constraints
- Source of truth: `EMS-PLAN.md` (sections 3.2, 7, 9–14). Never guess open questions (OQ-*); use documented assumptions
- **No real sending.** Mail goes only to Mailpit or the mock receiver. No real recipient addresses in seeds, tests or fixtures (use `example.com` / `.test`)
- Node 22 LTS runs **only in Docker** (`node:22-alpine`, `engines` pinned). Host Node (v23) is not used: install, dev server, Prisma, tests and workers all run via `docker compose` (dev service with bind mount + named `node_modules` volume)
- Stack versions as in CLAUDE.md (Next 15, React 19, Prisma 6, Auth.js v5, Zod v3, Tailwind 4, TanStack Query v5, Zustand v5, BullMQ + ioredis). Stable only; check compatibility at scaffold
- TS strict, no `any`. Zod on every input (bodies, query, CSV rows, env, webhooks). Consistent error shape. Invalid input never returns a 500
- Secrets only in `.env`; `env_file: .env` in Compose; `.env.example` kept in sync. `.gitignore` must have `.env`, `.env.local`, `.env*.local`, `node_modules/`
- Redis rate limits on all public endpoints (tracking, unsubscribe, webhooks, login)
- Auth middleware on everything except `/api/v1/t/*`, `/u/*`, the MTA webhook and the login page
- Internal tool, so Tailwind + shadcn transitions only. **No GSAP** (CLAUDE.md overrides the optional GSAP in EMS-PLAN phase 7)
- Event volume: assume about 1M rows/day. Every stats query reads rollups, never scans raw events
- Unit tests ship with each phase; integration and load tests come in phase 14

## Phases

### [x] Phase 0 — Scaffold + local infra
- **Do:** Next.js 15 app (App Router, TS strict, Tailwind 4, shadcn init), ESLint/Prettier, Vitest. Compose with `postgres:16`, `redis:7`, `mailpit`, `app` (dev target with hot reload + polling for Windows bind mounts). Scaffold and all package commands run inside the Node 22 container. Zod-validated env loader
- **Files:** `package.json`, `docker-compose.yml`, `Dockerfile`, `.env.example` (incl. `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `GOOGLE_ALLOWED_DOMAINS`, `PASSWORD_LOGIN_ENABLED`, `ADMIN_EMAILS`), `.gitignore`, `src/lib/env.ts`
- **Done when:** `docker compose up` serves the app, Mailpit UI opens, `lint` + `typecheck` + `test` pass, and a missing env var fails fast at boot

### [x] Phase 1 — Architecture doc + ADRs
- **Do:** topology diagram, dispatch rule (recipient → pair under warmup cap and brand), bounce/VERP design, event ingestion and partitioning plan. Check KumoMTA docs for HTTP inject API, per-source egress, log webhooks, OOB bounce and ARF parsing
- **Files:** `docs/architecture.md`, `docs/adr/0001-*.md` …
- **Done when:** every EMS-PLAN requirement maps to a component, and each KumoMTA item is marked verified or has a workaround
- **Risk:** a KumoMTA gap (e.g. ARF parsing) changes phases 7 and 9. Flag it before moving on

### [x] Phase 2 — Database schema
- **Do:** Prisma models from EMS-PLAN §3 (User, AuditLog, Brand, SendingDomain/Ip/Pair, WarmupPlan/Stage, Contact, ContactList, ListMembership, ImportJob/RowError, Template, Campaign, Message, Event, Suppression, DomainHealthSnapshot, AppSetting, plus daily rollup tables; `User.passwordHash` nullable for D8). Indexes on email, campaignId, messageId, event time. `Event` monthly partitions via a custom SQL migration
- **Files:** `prisma/schema.prisma`, `prisma/migrations/*`, `src/lib/db.ts`
- **Done when:** `prisma migrate dev` runs clean from empty, partitions exist, and contact email is unique + lowercased (enforced in DB)
- **Risk:** Prisma has no native partitioning. The partition key must be in the PK, and partition SQL must be checked against `migrate diff` drift

### [x] Phase 3 — Seed, rollups, retention
- **Do:** seed script (brands, 10 placeholder pairs on `.test` domains, warmup plans, admin users from `ADMIN_EMAILS`, up to 300k contacts, 1M events). Daily rollup job; retention job (drop raw partitions older than N days, keep aggregates)
- **Files:** `prisma/seed.ts`, `src/server/jobs/rollup.ts`, `src/server/jobs/retention.ts`
- **Done when:** the full seed loads, campaign summary query is under 1s (EXPLAIN recorded in ADR), and retention drops an old partition in a test

### [x] Phase 4 — API foundation + auth/RBAC
- **Do:** route wrapper (Zod parse, error shape, logging, no leaked stack traces). Redis sliding-window rate limiter. Auth.js v5:
  - Google provider (D7), same rules as Mailcraft: enabled only when ID + secret + `GOOGLE_ALLOWED_DOMAINS` are set; server-side check that `hd` AND the email domain are allowed and `email_verified === true` (the `hd` URL param is a UI hint only); lookup-only sign-in (never creates users); bootstrap admins from `ADMIN_EMAILS`
  - Credentials provider (D8) shown when `PASSWORD_LOGIN_ENABLED=true`, and forced on while Google SSO is not configured (anti-lockout, as in Mailcraft): argon2 hashes, login rate limit, invited users with a set password only, every login audited
  - JWT sessions (the Credentials provider requires them): short max-age, user status/role re-checked in the `jwt` callback so a disabled user is cut off quickly
- Roles ADMIN/OPERATOR, kept in the EMS DB (not Google), middleware, `requireRole()`. AuditLog writer. Users CRUD (admin only: invite, change role, disable, set/reset test password)
- **Files:** `src/server/api/*`, `src/lib/rate-limit.ts`, `src/auth.ts`, `middleware.ts`, `app/api/v1/users/*`
- **Done when:** Google login works on localhost with a dev OAuth client, and password login appears only when the toggle is on. Tests show non-company domain → denied, uninvited → denied, disabled user's session rejected, unauthenticated → 401, operator on an admin route → 403, bad body → 400, rate limit → 429
- **Risk:** the password toggle left on in production is a weaker login path. Phase 13 adds a boot warning plus a CI/deploy check

### [x] Phase 5 — Contacts + streaming CSV import
- **Do:** upload → BullMQ job → streaming parse (no full-file load), column mapping, normalize/lowercase, dedupe, syntax + optional role-account reject, suppression check, store source/consent. Progress endpoint, error CSV download (CSV-injection safe). Lists + memberships API
- **Files:** `app/api/v1/contacts/*`, `app/api/v1/imports/*`, `src/server/import/*`, `workers/import.ts`
- **Done when:** a 300k-row fake CSV imports with flat memory, the report counts (imported/dup/invalid/suppressed) are correct, and re-import is idempotent

### [x] Phase 6 — Templates + message builder
- **Do:** Mailcraft HTML intake (sanitize, block scripts, size warning above ~100 KB, CSS inline if needed), auto plain text, preview API. Builder: signed expiring tokens, click rewrite, open pixel (both per-campaign toggles), `List-Unsubscribe` + `List-Unsubscribe-Post`, unique Message-ID, Date, fixed per-pair return path (ADR-0003, no VERP), `X-EMS-ID`, MIME multipart. EMS builds the full message (D10 B)
- **Files:** `app/api/v1/templates/*`, `src/server/mail/build.ts`, `src/server/mail/tokens.ts`
- **Done when:** unit tests confirm required headers, the text part, rewritten links, that tampered or expired tokens are rejected, and that `<script>` is stripped

### [x] Phase 7 — Local MTA stack
- **Do:** add `kumomta` (Lua policy: 2 local "pairs" as egress sources, DKIM with test keys, delivery to the mock receiver/Mailpit, log hook → app webhook) and `mock-receiver` (Node `smtp-server`: `ok@`/`bounce-hard@`/`bounce-soft@`/`defer@`/`complain@` patterns)
- **Files:** `docker-compose.yml`, `infra/kumomta/*`, `infra/mock-receiver/*`
- **Done when:** a curl inject lands in Mailpit with a DKIM signature, and each mock pattern produces the expected log record at the webhook URL

### [x] Phase 8 — Campaigns + dispatch + injectors
- **Do:** campaign CRUD + schedule/pause/resume/cancel state machine. Dispatcher splits recipients across active pairs under warmup cap + `GLOBAL_DAILY_SEND_CAP`, and suppression is checked at enqueue and inject time. BullMQ injector workers inject one message per request (D10 B), many in parallel over keep-alive, to the Kumo HTTP API. Global kill switch. Large-campaign approval (D6): reads `AppSetting` (enabled + threshold); operator campaigns over the threshold go to `PENDING_APPROVAL`; admin campaigns skip it. Test-send to an allowlisted address only
- **Files:** `app/api/v1/campaigns/*`, `src/server/dispatch/*`, `workers/inject.ts`
- **Done when:** a seeded campaign fully delivers to the mock receiver, caps are never exceeded (unit + integration), and kill switch/pause stop injection within one batch
- **Risk:** injector throughput is the R-7 bottleneck. Measure early, tune in phase 14

### [x] Phase 9 — Tracking, unsubscribe, event ingestion
- **Do:** public open pixel, click redirect (bot flags: instant click, multi-link burst, scanner UA/IP), unsubscribe page + RFC 8058 one-click POST (no login, immediate suppression). Signed, idempotent MTA webhook → Events. Hard bounce/complaint → global suppression. Auto-pause a pair above thresholds (EMS-PLAN §14)
- **Files:** `app/api/v1/t/*`, `app/u/[token]/*`, `app/api/v1/webhooks/mta/*`, `src/server/events/*`
- **Done when:** duplicate webhooks create one event, one-click POST suppresses instantly and the address is never re-sent, and a simulated complaint spike pauses the pair

### [x] Phase 10 — Stats + pair health API
- **Do:** campaign/brand/pair stats from rollups (opens labelled directional, clicks bot-filtered). Daily DomainHealthSnapshot. Warmup advance/hold/step-back gates per EMS-PLAN §3.4. Pair management API (pause, resume, cap override with audit)
- **Files:** `app/api/v1/stats/*`, `app/api/v1/pairs/*`, `src/server/warmup/*`
- **Done when:** stats match raw-event counts on a fixture, and warmup gates advance/hold correctly in unit tests

### [x] Phase 11 — UI: shell, contacts, import, templates
- **Do:** login, role-aware nav, layout (mobile-first). Import wizard (drag-drop, mapping, progress, error report). Lists, contacts, suppression view. Template editor (paste HTML, desktop/mobile preview, text part, test-send)
- **Files:** `app/(dashboard)/*`, `src/components/*`, `src/hooks/*` (TanStack Query), `src/stores/*` (Zustand)
- **Done when:** an operator imports a CSV and creates + test-sends a template without touching the API directly

### [x] Phase 12 — UI: campaigns, dashboard, admin
- **Do:** campaign builder + review step + pre-send checklist (auth OK, unsubscribe present, suppression applied, cap headroom). Dashboard (metrics with plain-language help, per campaign/brand/pair, warmup progress, warnings). Admin: users, pairs, warmup controls, kill switch, settings (approval on/off + threshold), approval queue, audit log. Empty, error and loading states
- **Files:** `app/(dashboard)/campaigns/*`, `app/(dashboard)/dashboard/*`, `app/(dashboard)/admin/*`
- **Done when:** the full flow (import → campaign → send → numbers on dashboard) works in the browser, and a new operator finishes it unaided

### [x] Phase 13 — Security hardening + CI
- **Do:** security headers/CSP, CSRF check on mutations, secure cookies, session max-age (MFA is enforced by Google), loud boot warning + deploy check when password login is on in production, dashboard IP allowlist option, CSV export escaping audit. GitHub Actions: lint, typecheck, test, build, secret scan (gitleaks)
- **Files:** `next.config.ts`, `middleware.ts`, `.github/workflows/ci.yml`
- **Done when:** checklist in `docs/security.md` passes, CI is green on `staging`, and gitleaks finds nothing

### [x] Phase 14 — Integration, failure + load tests
- **Do:** compose-based integration tests (import → inject → mock → webhook → stats). Failure cases: MTA down, Redis down, duplicate/forged webhooks, soft/hard bounces, deferrals. Header tests. Load test: 300k campaign against the mock receiver, measuring end-to-end time, app-host CPU + DB load. Run it with the D10-B injector and with a small D10-A prototype (Kumo templating) and record both; switch to A only if B misses the target or A is clearly better
- **Files:** `tests/integration/*`, `tests/load/*`, `scripts/load-test.ts`
- **Done when:** all green, and 300k completes well inside a 4-hour window (target under 1h) with bounded queue depth
- **Risk:** Windows Docker I/O may skew numbers. Record the machine specs with results

### [x] Phase 15 — Cleanup + docs
- **Do:** README (setup, commands, architecture link), runbooks (pause pair, blocklist hit, complaint spike, DKIM rotation), update the EMS-PLAN §16 checklist, remove dead code
- **Files:** `README.md`, `docs/runbooks/*`, `EMS-PLAN.md`
- **Done when:** a fresh clone → `cp .env.example .env` → `docker compose up` → seed works first try

## Open decisions

## Decisions made
- KumoMTA + custom Next.js app (EMS-PLAN D-1)
- Local-first; dev mail only to Mailpit/mock receiver (D-5)
- Global suppression across both brands (D-7)
- Roles: Admin + Operator only (D-8)
- Opens shown as directional; clicks bot-filtered (D-10)
- Tracking/unsubscribe on a per-sending-domain subdomain (D-12); locally both use `TRACKING_BASE_URL`
- Work on branch `staging`
- Node 22 via Docker only, no host Node install (2026-12-02)
- **D1** — pnpm (via corepack in the container) — faster installs on a Docker volume, strict deps (2026-12-02)
- **D2** — Company SSO (OIDC) — leave system and Mailcraft already use it; MFA enforced at the IdP; EMS assigns roles (2026-12-02)
- **D4** — Same repo, `workers/` entry run as its own Compose service from the same image — shared code, one build (2026-12-02)
- **D5** — Vitest + Playwright (one e2e happy path) — native ESM/TS, faster in the container (2026-12-02)
- **D3** — Native PG monthly partitions for `Event` — retention drops a month instantly and frees disk (2026-12-02)
- **D6** — Approval for operator campaigns above a threshold (default on, 10k); admin campaigns skip it; admins can toggle on/off and change the threshold in a settings screen, audited (2026-12-02)
- **D7** — Google Workspace SSO — same as the leave system and Mailcraft (2026-12-02)
- **D8** — Email + password login alongside SSO, behind an env toggle — matches the pattern in the user's other systems; no mock OIDC server (2026-12-02)
- No GSAP (internal tool, per CLAUDE.md)
- Versions pinned to the CLAUDE.md majors, latest patch: Next 15.5.29 (Next 16 exists but out of stack), React 19.1, Zod 3.25.76, TS 5.9, Vitest 5.1, Tailwind 4.3. ESLint stays on 9 (deprecated upstream) because `eslint-config-next@15` caps at ^9 (2026-12-02)
- shadcn v4 init with Radix base (`radix-nova` style); it uses shadcn's own `cn` package instead of clsx + tailwind-merge — verified as published by the shadcn maintainer (2026-12-02)
- Host ports for Postgres/Redis are env-configurable (defaults 5434/6380): Mailcraft's local stack already holds 5432/6379 (2026-12-02)
- pnpm store lives inside the `node_modules` volume (`npm_config_store_dir`): a separate store volume made pnpm write a 525 MB store into the bind-mounted project folder (2026-12-02)
- Env vars are validated lazily (`env()`) plus once at server start via `instrumentation.ts`, so `next build` needs no secrets (2026-12-02)
- KumoMTA pinned to `2026.09.29-b90d8bc1`; all 5 EMS-PLAN capabilities verified against the image + upstream source (ADR-0001). Tenant = sending pair, Kumo campaign = EMS campaign (2026-12-02)
- No VERP: Kumo's OOB/ARF parsing on `bounce.<pairdomain>` is the "equivalent" EMS-PLAN allows; one fixed bounce address per pair (ADR-0003) (2026-12-02)
- Message correlation via EMS-generated UUIDv7 in Kumo metadata + `X-EMS-ID` header + `X-KumoRef` (ADR-0002) (2026-12-02)
- **D10** — B: EMS builds every full message; one inject request per recipient, in parallel — all message logic testable in one place, no template-injection risk; phase 14 benchmarks a small A prototype for comparison (2026-12-08)
- Auth aligned with Mailcraft + leave system (both in prod): env names `GOOGLE_ALLOWED_DOMAINS` (comma list) and `PASSWORD_LOGIN_ENABLED`; `hd` + email-domain + `email_verified` checks; lookup-only Google sign-in; password login forced on when Google is not configured. EMS keeps argon2 (Mailcraft uses bcrypt) and adds a periodic user-status re-check in the `jwt` callback (Mailcraft does not) (2026-12-08)
- **D9** — Auth.js v5, exact beta pinned (`next-auth@5.0.0-beta.32`, no `^`) — named in the stack, App Router-native; a documented exception to the stable-only rule; upgrades are deliberate (2026-12-08)
- Assumptions pending OQ-7/OQ-8: a pair may belong to one brand or be shared; send-day boundary is UTC; 3 soft bounces in 30 days suppress; raw events kept 60 days (ADR-0003/0005/0006) (2026-12-02)
- Event partitions live in schema `event_partitions` so Prisma never sees them (verified: zero drift); created by SQL function `ensure_event_partitions()`; no DEFAULT partition on purpose (ADR-0006) (2026-12-08)
- One generic `daily_stat` rollup table keyed by (scope, scope_id, day) instead of three per-scope tables — same columns, less duplication (2026-12-08)
- `campaign_link` table added (not in EMS-PLAN's entity list): click tokens reference a link position instead of carrying the URL, so links can't be turned into an open redirect (2026-12-08)
- Integration tests use a separate `ems_test` database (`TEST_DATABASE_URL`, name must end in `_test`, reset each run) via `pnpm test:int`; unit tests stay DB-free (2026-12-08)
- pnpm 10 blocks dependency install scripts: allow-list in `package.json` `pnpm.onlyBuiltDependencies` (Prisma, esbuild only) (2026-12-08)
- `message.first_opened_at` / `first_clicked_at` added: campaign-level unique opens/clicks cannot be summed from per-day rollups, so they are read from messages (2026-12-08)
- Seed config moved to `prisma.config.ts` (`package.json#prisma` is deprecated in Prisma 6.19); Prisma then no longer auto-loads `.env`, which is fine because Compose injects it (2026-12-08)
- Jobs are plain functions + a CLI (`pnpm job rollup|partitions|retention`) for now; BullMQ scheduling arrives with the worker service in phase 5 (2026-12-08)
- Message retention: delete by `created_at` older than `MESSAGE_RETENTION_MONTHS` (13), batched; new env keys `EVENT_RETENTION_DAYS`, `MESSAGE_RETENTION_MONTHS` (2026-12-08)
- Auth: user + role + isActive re-read from the DB on every request (`getSessionUser`) instead of a periodic re-check in the `jwt` callback: a disabled user is cut off on the very next request. Session max-age 8 h (2026-12-08)
- Auth: first Google sign-in of an `ADMIN_EMAILS` address creates that admin (bootstrap); everyone else must be invited (lookup-only, as Mailcraft) (2026-12-08)
- Middleware runs on the Node.js runtime (stable in Next 15.5): Auth.js's `jose` triggers Edge-runtime build warnings, and the app is self-hosted on Node (2026-12-08)
- Rate limits: API 600/min per user; login 20 per 15 min per IP + 5 per 15 min per email, fail-closed if Redis is down. Shared Redis client queues commands until connected (an early version rejected them and would have denied logins right after a restart) (2026-12-08)
- Added: `GET /api/v1/me`, break-glass CLI `pnpm user:password` (password via stdin), minimal `/login` + home page (phase 11 restyles them) (2026-12-08)
- Import upload is two-step with a raw `text/csv` body (streamed to a shared `uploads` volume, size-capped) instead of multipart (`formData()` buffers the whole file); step 2 `POST /imports/{id}/start` sets the mapping and queues it. The upload is deleted once processing ends (2026-12-08)
- **Middleware no longer runs for `/api/*`**: Next buffers bodies for middleware and silently truncated a 17 MB upload at 10 MB, which then imported as "COMPLETED". API auth stays in `apiRoute` (DB re-check); a unit test fails if any `/api/v1` handler is not wrapped in `apiRoute`; uploads whose size differs from `Content-Length` are rejected (2026-12-08)
- Import rules: suppressed rows are neither stored nor added to the list; re-import never blanks existing fields (non-empty values win, original `source` kept, brands merged); stray quotes tolerated (`relax_quotes`); at most 50k row errors stored per import (2026-12-08)
- Suppression API added (phase 11 needs it): any user can add; only admins can remove, and unsubscribes/complaints can never be removed (2026-12-08)
- Worker service (`docker compose` `worker`, same image) runs imports + scheduled maintenance (UTC): partitions 00:05, rollup of the last 2 days 00:20, retention 03:00 (2026-12-08)
- Email HTML sanitizer is a **deny-list on a parsed DOM** (htmlparser2), not an allow-list: Mailcraft output relies on `<!--[if mso]>` comments, VML namespaces and a `<style>` block, which allow-list sanitizers delete. Removed: scripts, event handlers, script/data URLs (except raster data images), frames, forms, svg, meta refresh, CSS expressions/@import, comments containing script. No CSS inlining: Mailcraft output is already inlined (2026-12-08)
- Templates compile once per campaign into literal chunks + slots, so per-recipient rendering is string concatenation. Merge tags: `first_name`, `last_name`, `email`, `unsubscribe_url`, `brand_name`, `postal_address`, with `{{tag|fallback}}`; unknown tags (e.g. Mailcraft's `{{TEST}}`) are warned at intake and sent as written. Without `{{unsubscribe_url}}` an unsubscribe + postal-address footer is appended (2026-12-08)
- Tracking: only http(s) links without merge tags and without `data-ems-notrack` are tracked; text-part links are not rewritten. Tokens: 24-byte payload + truncated HMAC-SHA256 (128-bit), TTL 180 d (open/click) and 730 d (unsubscribe); `TOKEN_SIGNING_SECRET_PREVIOUS` enables key rotation. `TRACKING_BASE_URL` may contain `{domain}` (D-12) (2026-12-08)
- `List-Unsubscribe` carries only the HTTPS one-click URL (`/api/v1/t/u/{token}`, RFC 8058); the visible body link goes to the page `/u/{token}`. No `mailto:` until inbound unsubscribe mail is actually processed: an unprocessed mailto would silently ignore opt-outs (2026-12-08)
- Extra headers: `Feedback-ID` (Gmail Postmaster FBL), `X-Tenant` + `X-Campaign` for KumoMTA routing (stripped by the MTA). Templates used by a non-draft campaign are frozen (copy to change) (2026-12-08)
- nodemailer pinned to 8.x (8.0.11): v10 dropped `mail-composer` and is outside Auth.js's optional peer range (2026-12-08)
- KumoMTA policy is one file for local + production (`KUMO_SMARTHOST` switches local smart-hosting + no TLS vs real MX + shipped shaping rules). Tenant (`X-Tenant`) is mandatory; untenanted messages park in an empty `quarantine` pool. Only Delivery/Bounce/TransientFailure/Expiration/AdminBounce/OOB/Feedback records are forwarded (100 per batch) (2026-12-08)
- MTA webhook (`POST /api/v1/webhooks/mta`) is built now (signature + envelope + enqueue to `mta-events`); the worker that turns records into events is phase 9. Status contract: 202 queued, 401 bad signature (Kumo retries), 400 malformed batch (Kumo drops) (2026-12-08)
- Mock receiver patterns: `bounce-hard*` 550 5.1.1, `bounce-soft*` 552 5.2.2, `defer*` 451, `complain*` → ARF, `oob*` → async DSN, else accept + copy to Mailpit; stats on :8090 (2026-12-08)
- Dispatch: message ids are UUIDv7 generated in SQL (`uuidv7()` function) at plan time; new status `DISPATCHED` (pair assigned + capacity reserved + inject job queued). Pairs chosen by unweighted rendezvous hashing per contact with overflow to the next preference when a pair is full (weights would change daily and weaken stickiness) (2026-12-08)
- Caps: Redis counters per pair + global, reserved atomically in one Lua call, released on skip/failure/requeue, rebuilt from the DB if a key is missing. A pair with no warmup start date or a gap in its plan gets 0, never "unlimited". Throttle = per-campaign hourly counter (2026-12-08)
- Stop: kill switch (`AppSetting` + Redis flag) and per-campaign pause/cancel flags are checked before **every** message; Redis errors count as "stop". Both also suspend KumoMTA via its admin API (`ems-app` group granted in `acl.toml`, since Kumo's default ACL refuses admin endpoints to Basic-auth users). An MTA-side failure is logged; the EMS-side stop still holds (2026-12-08)
- Inject jobs: 50 messages, `INJECT_CONCURRENCY` (16) in parallel, 6 attempts with backoff (~10 min); afterwards the messages return to QUEUED. Permanent MTA rejections fail only that message. Test sends go only to the admin-managed `testSend.allowlist`, are not stored as messages, subject prefixed `[TEST]` (2026-12-08)
- Integration tests use their own Redis database (`TEST_REDIS_URL`, `/1`, flushed per run): sharing the dev Redis would have let tests flip the kill switch and caps of the running dev worker (2026-12-08)
- Local KumoMTA now has 4 pairs (matching the seed's stage A) (2026-12-08)
- Event ingestion is idempotent end to end: events are inserted with `ON CONFLICT DO NOTHING RETURNING`, and message status, suppressions and health counters change only for events that were new. Message status never downgrades (a late deferral cannot undo DELIVERED; an async bounce does override it). AdminBounce records create no event (2026-12-08)
- Unsubscribe: GET `/u/{token}` only shows a confirmation (link scanners prefetch GETs); the button or the RFC 8058 POST suppresses synchronously before responding. Expired-but-genuine unsubscribe tokens still work. The UNSUBSCRIBE event is written only when the suppression row is new. The one-click URL's GET redirects to the page on the same host (`track.<domain>` in production), never the dashboard host (2026-12-08)
- Tracking: pixel always returns the GIF (no token oracle); clicks redirect only to the stored campaign link (no open redirect), expired tokens still redirect without recording. Machine opens = Apple MPP (17.0.0.0/8 or bare `Mozilla/5.0`), scanner UAs, opens < 5 s after sending; bot clicks = HEAD, scanner UAs, < 10 s after sending, or 3+ clicks on one message within 3 s. Tokens are redacted from request logs (2026-12-08)
- Auto-pause (EMS-PLAN §14): per-pair daily Redis counters; pause when complaints > 0.2% or hard bounces > 2%, only after 200+ attempts (tiny day-1 samples never trigger it). Pausing stops dispatch and suspends the tenant in KumoMTA for 30 days until resumed (2026-12-08)
- Login rate limits now count **failed** attempts only (new read-only `isRateLimited`): counting every attempt locked the admin out after a few normal sign-ins (2026-12-08)
- Warmup progress is stored (`sending_pair.warmup_day`), not derived from the calendar: the daily health job (00:30 UTC) applies the §3.4 gates once per pair and day. PAUSE: blocklisted or complaints > 0.3%. STEP_BACK (to the start of the previous stage): complaints ≥ 0.1%, hard bounces > 2%, deferrals > 20%. HOLD: deferrals > 10% or < 50% of the cap used (too little volume to judge). ADVANCE otherwise (2026-12-08)
- Dashboard stats read `daily_stat` only; a `rollup-today` job refreshes today every 5 minutes (`computedAt` shows freshness). Brand/pair "unique" opens/clicks are per-day sums (labelled in `notes`); campaign pages keep exact uniques. Opens are labelled directional; bot clicks excluded (2026-12-08)
- Pair actions (admin): activate (needs a warmup plan + ACTIVE domain; starts day 1 today), pause, resume (lifts the stored KumoMTA tenant suspension), disable; PATCH for cap override, brand, plan, warmup-day correction. All audited (2026-12-08)
- UI data layer: TanStack Query owns server state, Zustand only UI state (mobile menu, import-wizard draft). Mutations refresh via `refresh()` = cancel in-flight + invalidate: a plain invalidate joins an in-flight first load and showed stale lists (found by the e2e test). List/template detail keys use their own root (`["list", id]`, `["template", id]`) so refreshing a collection never refetches a just-deleted item (2026-12-09)
- Signed-in pages live in `app/(dashboard)`; its layout re-reads the user from the DB (`getSessionUser`) and passes it to the shell via context. `/` redirects to `/lists` until the phase 12 dashboard (2026-12-09)
- Template editor: preview is the server's sanitized HTML in an iframe with an empty `sandbox` (no scripts/same-origin); merge tags shown unrendered. Plain text is "generated" or "written by hand"; for an existing template the mode is detected by comparing the stored text with what the server generates. Updates send only changed fields (a rename must not trip the frozen-template rule). Test send needs a saved, unchanged template (the server sends the stored version) (2026-12-09)
- Import detail "Invalid rows (CSV)" download is shown only when `invalid > 0`: the error CSV holds invalid rows only, not duplicates/suppressed (2026-12-09)
- Playwright e2e runs in Compose profile `e2e` (`mcr.microsoft.com/playwright:v1.65.2-noble`, must match `@playwright/test`) with `network_mode: service:app` so `localhost:3000` matches `AUTH_URL`; browsers from the image, runner from the shared `node_modules` volume. `pnpm e2e:setup` creates `e2e.operator@example.test` with a password rotated on each run (written to gitignored `tests/e2e/.auth/`) and allowlists `e2e.inbox@example.test` (dev DB only, refuses production). Host entry: `sh scripts/e2e-ui.sh` (2026-12-09)
- Fixed a pre-existing font bug from the shadcn init: `--font-sans: var(--font-sans)` was cyclic and the Geist variable sat on `<body>` while `font-sans` is applied to `<html>`, so every page rendered in a serif fallback (2026-12-09)
- Phase 12 supporting APIs (the UI needed them, as phase 11 added brands/test-send): `GET /api/v1/campaigns/{id}/checklist` (pre-send review: recipients, suppressions applied, domain auth = pair domain ACTIVE, unsubscribe, content warnings, today's cap headroom incl. the global cap, kill switch/approval/past schedule), `GET /api/v1/audit` (admin, keyset by id, action-prefix filter, BigInt id as string), `GET /api/v1/warmup-plans` (admin). Checklist "fail" items (no recipients, no verified pair, zero capacity, past schedule) disable Schedule; warnings don't (2026-12-09)
- Approval queue = campaigns in PENDING_APPROVAL (client filter of the campaign list); admin approve/reject also on the campaign page. Admin screens are guarded server-side (`admin/layout.tsx` → 404 for operators) on top of the API role checks (2026-12-09)
- Dashboard: GLOBAL/brand totals from rollups (lag ≤ 5 min, freshness shown) + exact live numbers for the 6 most recent campaigns (campaign summary), so a just-sent campaign shows immediately. Daily volume is a single-series bar chart with per-bar tooltip and a table view; warnings: kill switch, paused pairs, live complaint > 0.1% / hard bounce > 2% (≥ 50 attempts), pending approvals. `/` now redirects to `/dashboard`. Kill-switch banner on every page (2026-12-09)
- `pnpm e2e:setup` also creates `e2e.admin@example.test` (rotated password); `admin-screens.spec.ts` checks the admin screens read-only (never toggles the kill switch on the shared dev stack). Playwright per-test timeout 240 s (2026-12-09)
- CSRF: Origin / Sec-Fetch-Site check in `apiRoute` for signed-in mutations (403 "Cross-site request refused"); no CSRF tokens (SameSite=Lax cookie + Origin check is the OWASP-recommended pair for JSON APIs; server actions and Auth.js have their own). Non-browser calls without Origin fall through to auth (2026-12-09)
- CSP: per-request nonce + `'strict-dynamic'` set in middleware (pages); `default-src 'none'` on `/api/*` via `next.config` headers. `img-src https: http:` and `style-src 'unsafe-inline'` are deliberate: the template preview is a srcdoc iframe, which inherits the page CSP, and shows the email's remote images and inline styles. Other headers + HSTS (production only) in `next.config.ts` (2026-12-09)
- `useSecureCookies` in the shared `authConfig` (production or https `AUTH_URL`) so middleware and Auth.js agree on the `__Secure-` cookie name (2026-12-09)
- New optional env `DASHBOARD_IP_ALLOWLIST` (IPs/CIDRs via `node:net` BlockList; malformed → boot error). Non-allowed IPs get 404 on pages and signed-in API; public endpoints never restricted (2026-12-09)
- Password login in production: 3 loud boot log lines + `pnpm check:deploy` fails unless `--allow-password-login` (deliberate break-glass). The deploy check also requires https URLs, empty `KUMO_SMARTHOST`, Google SSO configured (2026-12-09)
- CI (`.github/workflows/ci.yml`): checks job (lint, typecheck, format, unit, build), integration job (Postgres/Redis service containers, `trust` auth on the throwaway DB, per-run `openssl rand` secrets), gitleaks v8.30.1 via its Docker image on full history (the gitleaks GitHub Action needs a licence for org repos). Actions pinned to current majors: checkout v7, setup-node v7, pnpm/action-setup v6 (2026-12-09)
- Phase 14 adds only the missing failure tests (MTA outage, forged/duplicate webhooks, bounce types and deferrals were already covered): `tests/integration/redis-down.int.test.ts` (stop flags and kill switch fail to "stop", dispatcher halts, login limiter fails closed, API limiter fails open). Compose-based pipeline test is a script against the running stack (`pnpm test:stack`, `tests/integration/stack-pipeline.ts`): all 6 mock patterns → statuses, suppressions, campaign stats, recipient headers (DKIM, RFC 8058, Feedback-ID, routing headers stripped), forged webhook 401 (2026-12-09)
- Mock receiver: new `load*` pattern accepts without copying to Mailpit (300k copies would have loaded Mailpit and skewed the numbers) (2026-12-09)
- Load test raises capacity with a temporary one-stage warmup plan, not `capOverride` (which by design can only lower a cap), restored in `finally` and on SIGINT/SIGTERM. `--reset-health` (dev only) clears today's live health counters: synthetic smoke-test complaints auto-paused two pairs in the first attempt (2026-12-09)
- **D10 confirmed B**: 300k end to end in 887 s (338 msg/s) vs the A prototype 478 s (628 msg/s, MTA path only). KumoMTA (~11 cores, DKIM) is the bottleneck in both; B meets the target 4× over and keeps all message logic in EMS. Details: `docs/load-test.md` (2026-12-09)
- First-run setup is `sh scripts/init-env.sh [admin-email]` (creates `.env` from `.env.example` with random local secrets and matching URLs; refuses to overwrite) instead of a bare `cp .env.example .env`: the example deliberately has empty secrets, which the env loader rejects at boot (2026-12-09)
- CLI scripts strip a leading `--` (`src/lib/cli-args.ts`): pnpm 10 forwards it, and `pnpm user:password -- --email …` (the documented form) failed with "Unexpected argument". Found by the fresh-clone check (2026-12-09)
- Campaign summaries keep polling for 15 minutes after COMPLETED (`isSettling`): a campaign completes when everything is handed to KumoMTA, but delivery/bounce/complaint reports arrive afterwards via the webhook; the page and dashboard had frozen on early numbers (e.g. "1 / 3" delivered, open rate 300%) until reload. Found in the final e2e run (2026-12-09)
- `serverExternalPackages: ["bullmq"]`: bundling BullMQ made `next build` warn about its optional `@valkey/valkey-glide` client (2026-12-09)
- `pnpm load-test:cleanup` (dev only) removes all load-test data and resets today's cap counters: after the 600k load messages, the safety caps (global 300k/day, 1,500 per pair at warmup) correctly blocked all local sending until UTC midnight (2026-12-09)
- Stale server actions (a page left open across a deploy or dev rebuild submits an action id that no longer exists → "UnrecognizedActionError"): the password form reloads the page once (sessionStorage guard against loops), and `login/error.tsx` covers the Google form. Root `not-found.tsx` added (2026-12-09)
- Login page redesigned: brand panel (desktop), Google button with its mark + pending state, password show/hide, "Local mode" notice when Google SSO is not configured (never in production). Production login stays Google SSO only (owner's rule; enforced by `pnpm check:deploy`) (2026-12-09)
- Owner-approved local test account with a short password (below the 12-character rule) created by a one-off script, not via `user:password`: the rule stays in code for every other path (2026-12-09)
- **Inject with `template_dialect: "Static"`**: KumoMTA renders HTTP-injected content as a Jinja template by default, so an unknown merge tag kept "as written" (e.g. `{{customer.First_Name | capitalize}}` from another tool) failed every message ("undefined value"), and sender-controlled `{{ }}` text was evaluated by the MTA (the template-injection risk ADR-0007 meant to rule out). Found by the owner's first manual test send; covered by `client.test.ts` and the stack test's template (2026-12-09)
- Sign out no longer uses a server action: it calls Auth.js's sign-out endpoint from the client (`next-auth/react`), which has no build-specific id to go stale after a deploy. `(dashboard)/error.tsx` reloads once on any stale action and offers retry otherwise. Server actions now remain only on /login and the unsubscribe page, both with stale-page handling (2026-12-09)
- Home redirect moved from a `(dashboard)/page.tsx` `redirect()` to a `next.config` HTTP redirect (`/` → `/dashboard`); sign-in and the signed-in `/login` bounce go straight to `/dashboard`. The RSC redirect sometimes did not fire on the client navigation after sign-in (empty page under the shell) (2026-12-09)
- Pair edit dialog redesigned after an admin saved a cap override of 0 (pair sent nothing): live "Day N allows X emails/day", the override is an opt-in "Send less than the warmup plan allows" switch, values above the plan's cap or below 1 are blocked with the reason, and a summary shows the effective limit. API now refuses `capOverride: 0` ("use pause"). Table wording "limited to X/day" (2026-12-09)

## Out of scope
- EMS-PLAN phase 10: domains, DNS automation script, PTR, Postmaster/SNDS, real warmup
- Production deploy, server hardening, off-server backups (needs infra / OQ-9)
  - Infra update 2026-12-08: all 11 domains are bought (accepted as-is). Server .40 is **not available**, so the app host is TBD (one of .30–.39 → 9 sending pairs, or a separate VPS). Decide before production; the local build supports any pair count
- Real list import (OQ-5, OQ-6). Fake data only
- Reply handling, per-brand subscription preferences

## Progress log
- 2026-12-02 — plan created
- 2026-12-02 — Docker-only Node; D1 pnpm, D2 SSO, D4 same-repo workers, D5 Vitest settled; added D7 (IdP) and D8 (local SSO mock); D3, D6 still open
- 2026-12-02 — D3 partitions, D6 toggleable approval, D7 Google Workspace, D8 password login behind toggle settled; all decisions closed
- 2026-12-02 — plan approved
- 2026-12-02 — Phase 0 done: Next 15 + shadcn scaffold, Docker dev stack (app/postgres/redis/mailpit), Zod env loader with fail-fast; lint/typecheck/tests/prod build green
- 2026-12-02 — D9 opened: Auth.js v5 is beta vs the stable-only policy; blocks phase 4
- 2026-12-02 — Phase 1 done: `docs/architecture.md` + ADR-0001…0007; every KumoMTA item verified (4 runtime details flagged "verify in phase 7"). D10 opened (message rendering). Paused before phase 2 for D9/D10 and review of ADR assumptions
- 2026-12-08 — D9 settled (user delegated): Auth.js v5 beta, exact pin
- 2026-12-08 — D10 settled: B, with an A benchmark in phase 14. Auth env names/rules aligned with Mailcraft and the leave system (`.env.example` keys renamed)
- 2026-12-08 — Fixed outdated plan lines (phase 6 VERP → fixed return path; phase 8 batch → one message per request). Recorded infra update (domains bought, .40 unavailable). Starting phase 2
- 2026-12-08 — Phase 2 done: Prisma 6.19.3 schema (22 models), init migration with monthly `event` partitions + lowercase/sanity CHECKs, zero drift; 7 integration tests green on `ems_test`
- 2026-12-08 — Phase 3 done: SQL-generated seed (small default; `--size large` = 300k contacts / 378k messages / 1.01M events in 95 s), daily rollup (all scopes, GROUPING SETS), partition maintenance + retention + message cleanup jobs (`pnpm job …`). Campaign summary 22 ms cold / 8 ms warm (target < 1 s), EXPLAIN in ADR-0006. 16 integration tests green
- 2026-12-08 — Phase 4 done: API wrapper (auth, roles, rate limit, Zod, error mapping), Redis sliding-window limiter, Auth.js v5 (Google rules + password break-glass), Node middleware, audit log, users API with lockout guards. Password login verified end-to-end on the dev server; **Google round trip still needs the user's dev OAuth client** (claims logic unit-tested). 68 unit + 30 integration tests green; production build has no warnings
- 2026-12-08 — Phase 5 done: streaming CSV import (upload → mapping → BullMQ worker), lists/contacts/suppressions APIs, worker service with maintenance schedules. 300k-row CSV via API + worker: 56 s, worker memory flat (162→167 MB), counts exact (294,000 / 3,000 dup / 3,000 invalid), re-import adds 0. Found + fixed silent 10 MB body truncation by middleware. 110 unit + 37 integration tests green
- 2026-12-08 — Phase 6 done: template intake (sanitize, text part, warnings, preview API, CRUD), signed tokens, compiled templates, full MIME builder with all §11 headers. A real Mailcraft template keeps its MSO/VML markup; it has no `{{unsubscribe_url}}` (footer gets appended) and uses an unknown `{{TEST}}` tag. 155 unit + 37 integration tests green
- 2026-12-08 — Phase 7 done: KumoMTA (pinned) + mock receiver in Compose; one policy for local/prod; signed log webhook; `pnpm mta:smoke` passes all 6 patterns, DKIM verifies, auth enforced. Found + fixed: log-hook batches re-sent after success (`send_batch` must return a string) and bounce reports being relayed (`LogThenDrop`). All 4 "verify in phase 7" items closed (ADR-0001). 177 unit + 41 integration tests green
- 2026-12-08 — Phase 8 done: campaign API + state machine, approval (D6), settings, kill switch, dispatcher (plan, caps, rendezvous, window, throttle), injectors, test send, worker wiring. E2E (`pnpm e2e:campaign`): 969-recipient seed campaign planned, dispatched, injected via KumoMTA and accepted by the mock receiver in ~10 s, then auto-completed. Kill switch verified live (Kumo suspension on/off after an ACL fix). 197 unit + 53 integration tests green
- 2026-12-08 — Phase 9 done: events worker (Kumo records → events, statuses, suppressions, soft-bounce limit, auto-pause), tracking worker (opens/clicks with machine/bot flags), public pixel/click/one-click endpoints, unsubscribe page. Live: 962-recipient campaign all DELIVERED within ~13 s via the log webhook; open, click, page and one-click unsubscribe verified against the running stack. 215 unit + 69 integration tests green
- 2026-12-08 — Phase 10 done: stats API (overview/brands/pairs from rollups), pairs API (list with cap/usage/live health, actions, patch, health history), daily health snapshot + warmup gates, `rollup-today` every 5 min. Stats verified equal to raw event counts; gates unit-tested; live endpoints show the 4 stage-A pairs at day 4 / 1,500 cap. 234 unit + 75 integration tests green
- 2026-12-09 — Phase 11 IN PROGRESS (session handoff). Done so far: API additions `GET /api/v1/brands`, `GET /api/v1/test-send` (allowlist), `POST /api/v1/templates/{id}/test-send`; test send extracted to `src/server/mail/test-send.ts` (campaigns reuse it); installed @tanstack/react-query, zustand, @playwright/test + shadcn table/badge/dialog/dropdown-menu/select/textarea/tabs/progress/separator/sheet/sonner/skeleton/checkbox/switch/tooltip; written (NOT yet typechecked): `src/lib/api-client.ts`, `src/lib/upload.ts` (XHR upload progress), `src/lib/format.ts`, `src/components/providers.tsx`, `src/stores/ui.ts`, `src/stores/import-wizard.ts`, `src/hooks/types.ts`, `src/hooks/use-audience.ts`, `src/hooks/use-templates.ts`. Still to do: `(dashboard)` layout + role-aware AppShell (sidebar + mobile Sheet), move `/` into the group (redirect to /lists until phase 12), pages /lists, /lists/[id], /imports, /imports/new (wizard), /imports/[id], /suppressions, /templates, /templates/new, /templates/[id] (editor: sandboxed iframe preview desktop/mobile, text tab, warnings, test-send dialog), then Playwright happy-path (run in `mcr.microsoft.com/playwright:v1.65.2-noble` via a Compose `e2e` profile), typecheck/lint/all tests
- 2026-12-09 — Phase 11 done: dashboard shell (role-aware sidebar + mobile sheet), lists/list detail/all contacts, imports list + 2-step wizard (drag-drop, XHR upload progress, mapping with sample values, options) + live import report, suppressions (search, reason filter, add, admin remove), templates list + editor (sandboxed desktop/mobile preview, text tab, warnings, test-send dialog). Playwright happy path (login → list → CSV import 3/1/1 → template → test send → arrives in Mailpit) green in 39 s. 242 unit + 75 integration tests green
- 2026-12-09 — Phase 12 done: campaigns list/builder/review (checklist, test send, schedule) + live view (progress, stat tiles, pause/resume/cancel/approve), dashboard (stat tiles with plain-language help, daily bars, recent campaigns, brands, pairs/warmup, warnings), admin approvals/pairs & warmup/users/settings (kill switch, approval, test inboxes)/audit log. E2E full flow (import → template → test send → campaign → delivered 3/3 on dashboard) + admin screens green; 6 new integration tests (checklist, audit)
- 2026-12-09 — Phase 13 done: security headers + nonce CSP, CSRF Origin check, secure cookies, IP allowlist option, password-login boot warning + `pnpm check:deploy`, CSV export audit (one export, formula-safe), CI workflow, `docs/security.md`. gitleaks: no leaks (history + working tree). 256 unit tests + both e2e specs green under the CSP. **CI run itself not yet observed: needs a push to `staging`**
- 2026-12-09 — Phase 14 done: Redis-down integration tests, live-stack pipeline test (6 patterns, suppressions, stats, headers, forged webhook; passes in 6 s), load-test harness (B and A prototype). 300k: B 14.8 min end to end (peak inject queue 3,966 jobs, events queue ≤ 6, Postgres ≤ 167 commits/s), A 8 min. Results in `docs/load-test.md` and `tests/load/results/`
- 2026-12-09 — Phase 15 done: README (setup, commands, layout, production gate), runbooks (pause pair, complaint spike, blocklist hit, DKIM rotation), `docs/load-test.md`, EMS-PLAN §16 updated, unused `separator` component removed. Fresh copy of the working tree (gitignored files excluded) as a separate Compose project: init-env → up → migrate → seed → admin → `test:stack` + both Playwright specs green first try after the `--` fix
- 2026-12-09 — Status: built
- 2026-12-09 — Final sanity: CI green on `staging` (checkpoint a5f8577: checks + build, integration, gitleaks). Fixed after it: stale campaign numbers after completion, BullMQ build warning, load-test cleanup. Local test accounts `admin@ems.test` / `operator@ems.test` created (passwords given in chat only)
- 2026-12-09 — Login fixes after owner testing: stale-action reload, 404 page, login redesign; e2e selectors updated (button "Sign in", exact "Password" label), longer post-login wait. 258 unit tests, both e2e specs green
- 2026-12-09 — Fixed test sends/campaigns failing for templates with unknown `{{…}}` tags (KumoMTA templating switched off per message). Dark mode added (next-themes with CSP nonce; toggle in sidebar and on login)
- 2026-12-09 — Owner testing fixes: sign out crashed on a stale page (now Auth.js client sign-out + dashboard error boundary), post-login empty page at `/` (now HTTP redirect). E2E covers sign-out
- 2026-12-09 — Pair edit dialog made self-explanatory (warmup explained inline, limit can only go lower, 0 refused); pair 1 restored to day 4 without limit (audited)
- Open for phase 10: no way to register real pairs (domain + IP + hostname) yet; the current 10 are seed data
- 2026-12-09 — Final sanity before commit: typecheck, lint, format, 258 unit, 85 integration, stack pipeline, 2/2 e2e, production build (no warnings), gitleaks clean, no credentials in tracked files
- 2026-12-09 — RCS written: `docs/rcs/2026-12-09-ems-local-build/decisions.md`
