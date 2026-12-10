# EMS local build (EMS-PLAN phases 2–9, ticket phases 0–15): decisions

Date: 2026-12-09 · Branch: `staging` · Commits: `9d2cd11` (phases 0–10), `4db5c74` + `a5f8577` (phases 11–15 checkpoints) and the follow-up polish commit · Plan: [.claude/tickets/2026-12-02-ems-local-build.md](../../../.claude/tickets/2026-12-02-ems-local-build.md) · Architecture: [docs/architecture.md](../../architecture.md), ADRs in [docs/adr/](../../adr/)

## Context

- The company sends opt-in marketing email for several brands and wants to do it from its own servers instead of a paid ESP: 11 Leaseweb IPs, 11 purchased domains, KumoMTA as the MTA (EMS-PLAN D-1).
- Nobody on the team has run email-sending infrastructure before, so the build had to make deliverability rules (warmup, suppression, bounce/complaint handling) automatic, not tribal knowledge.
- The goal of this ticket was a complete system that runs locally with `docker compose up` and handles a 300k-recipient campaign, so the production phase only adds DNS, PTR, servers and warmup.
- No real mail could be sent while building: everything goes to a mock receiver and Mailpit.
- Login had to match the team's other production systems (Mailcraft, leave system): Google Workspace SSO, with a break-glass password.

## Decisions

### 1. KumoMTA + a custom Next.js app, one repo, workers as a second service (D-1, D4)

- **Decision:** one Next.js 15 codebase holds the UI, the API and the background workers (`workers/`), run as two Compose services from the same image. KumoMTA (pinned `2026.09.29-b90d8bc1`) does SMTP, DKIM, queues and bounce/feedback parsing.
- **Why:** shared code and one build; KumoMTA covers every MTA capability EMS-PLAN needs (verified against the image, ADR-0001).
- **Accepted cost:** the team learns KumoMTA's Lua policy instead of a hosted API.

### 2. EMS builds every message; KumoMTA only delivers it (D10 = B)

- **Decision:** EMS renders each message in full (headers, tokens, unsubscribe, MIME) and injects one message per HTTP request, many in parallel. KumoMTA is told the content is final (`template_dialect: "Static"`).
- **Why:** all message logic is in one tested place, and sender-controlled text is never evaluated by the MTA. Load test: 300k in 14.8 min (target < 1 h). A KumoMTA-templating prototype (option A) was ~1.9× faster on raw injection, but KumoMTA's CPU is the limit in both, and in production the warmup caps are the real limit.
- **Accepted cost:** one HTTP request per recipient. The `Static` setting was added after the first manual test: without it, KumoMTA's default Jinja rendering failed templates with tags from other tools (`{{customer.id}}`).

### 3. A sending "pair" = one IP + one domain + one KumoMTA tenant

- **Decision:** dispatch assigns each recipient to a pair by rendezvous hashing (sticky per contact), with overflow to the next pair when one is full. The tenant is set by an `X-Tenant` header that KumoMTA strips; untenanted mail parks in a quarantine pool.
- **Why:** reputation is tracked per IP and domain; stickiness keeps a recipient on the same sender.

### 4. Caps are hard limits, enforced before every message

- **Decision:** daily caps per pair (from the warmup plan) and a global cap (`GLOBAL_DAILY_SEND_CAP`, 300k) are reserved atomically in Redis. A pair with no plan or no start date gets 0, never "unlimited". A cap override can only **lower** a pair's cap; 0 is refused (use Pause).
- **Why:** a cap that can be raised by mistake defeats warmup. The pair edit dialog states this and shows today's effective limit after an admin saved an override of 0 during testing.
- **Accepted cost:** load tests need a temporary high-cap warmup plan instead of an override.

### 5. Warmup is stored, not derived from the calendar

- **Decision:** `sending_pair.warmup_day` moves once a night: advance when the day was clean, hold on deferrals > 10% or too little volume, step back on complaints ≥ 0.1% / hard bounces > 2% / deferrals > 20%, pause on blocklisting or complaints > 0.3%. Default plan: 200/day on day 1 up to 30,000/day from day 29.
- **Why:** a calendar-based day would keep growing volume while the reputation is bad.

### 6. Automatic safety stops

- **Decision:** live per-pair counters pause a pair when complaints exceed 0.2% or hard bounces 2% (after 200+ attempts that day) and suspend its tenant in KumoMTA. A global kill switch and per-campaign pause/cancel are checked before every message; a Redis error counts as "stop".
- **Why:** the system must fail safe; during the load test this net fired on synthetic complaints exactly as designed.

### 7. Suppression is global and permanent for recipient choices (D-7)

- **Decision:** one suppression list across all brands, checked at planning and again at inject. Hard bounces, complaints, unsubscribes and 3 soft bounces in 30 days are added automatically; unsubscribes and complaints can never be removed.
- **Why:** a person's opt-out applies to the company, not one brand, and re-mailing complainers damages every domain.

### 8. No VERP; KumoMTA's bounce/ARF parsing on `bounce.<domain>` (ADR-0003)

- **Decision:** one fixed return path per pair. Messages are correlated by an EMS UUIDv7 in KumoMTA metadata, `X-EMS-ID` and the KumoMTA reference (ADR-0002).
- **Why:** KumoMTA's out-of-band DSN and ARF parsing is the "equivalent" EMS-PLAN allows, and avoids per-recipient bounce addresses.

### 9. Event ingestion is idempotent and partitioned (D3, ADR-0006)

- **Decision:** KumoMTA's log hook posts signed batches; events insert with `ON CONFLICT DO NOTHING`, and side effects happen only for new events. Status never downgrades (a late deferral can't undo a delivery). Events live in native monthly Postgres partitions (raw kept 60 days); dashboards read daily rollups.
- **Why:** webhooks retry, and ~1M events/day must not slow the dashboard.

### 10. Tracking and unsubscribe are built for scanners and law (D-10, RFC 8058)

- **Decision:** signed, expiring tokens; the pixel always returns a GIF; clicks redirect only to the stored campaign link. Machine opens (Apple MPP, scanners) and bot clicks are flagged and excluded. `List-Unsubscribe` carries the one-click HTTPS URL; the page link only confirms on GET, so link scanners can't unsubscribe people.
- **Why:** opens are directional at best, and an unprocessed `mailto:` unsubscribe would silently ignore opt-outs.

### 11. Login: Google Workspace SSO in production, password locally (D7, D8, D9)

- **Decision:** Auth.js v5 (exact beta pin). Google checks `hd`, the email domain and `email_verified`, and only signs in invited users (plus `ADMIN_EMAILS` bootstrap). Password login (argon2) is behind `PASSWORD_LOGIN_ENABLED` and forced on while Google isn't configured. The user is re-read from the DB on every request.
- **Why:** same rules as Mailcraft and the leave system; disabling a user takes effect on their next click.
- **Accepted cost:** the beta pin is an exception to the stable-only rule. `pnpm check:deploy` fails if Google SSO is missing or password login is on in production.

### 12. Security hardening (phase 13)

- **Decision:** per-request nonce CSP (`strict-dynamic`) on pages and `default-src 'none'` on the API; CSRF check by Origin / `Sec-Fetch-Site` on signed-in mutations; secure `__Secure-` cookies in production; an optional dashboard IP allowlist; formula-safe CSV exports; HSTS and the usual headers.
- **Why:** an internal tool with send power is a high-value target. Checklist: [docs/security.md](../../security.md).
- **Accepted cost:** the CSP allows `https:` images and inline styles because the template preview (a sandboxed iframe) shows the email's own content.

### 13. Templates: deny-list sanitizer, frozen after use

- **Decision:** Mailcraft HTML is sanitized on a parsed DOM by removing scripts, handlers, frames, forms and dangerous URLs, while keeping MSO/VML markup and `<style>`. Unknown merge tags are warned about and sent as written; a footer is added when `{{unsubscribe_url}}` is missing. Templates used by a sent campaign can't be edited (copy instead).
- **Why:** allow-list sanitizers delete the Outlook markup Mailcraft relies on.

### 14. Approval for large operator campaigns (D6)

- **Decision:** operator campaigns above a threshold (default on, 10,000) wait for an admin; admins skip it. The threshold is a setting, audited.

### 15. UI data layer and resilience to deploys

- **Decision:** TanStack Query for server state, Zustand only for UI state. Mutations cancel in-flight queries before invalidating. Campaign numbers keep refreshing for 15 minutes after completion. Sign-out uses the Auth.js endpoint, and pages with a stale server action reload themselves once.
- **Why:** each rule fixes a bug found in testing: stale lists after create, frozen "1 / 3 delivered", and crashes on tabs left open across a rebuild.

### 16. Dark mode

- **Decision:** `next-themes` with Light / Dark / System, saved per browser, toggles in the sidebar and on the login page. Its anti-flash script gets the CSP nonce. Email previews stay white.

### 17. Testing approach

- **Decision:** Vitest unit tests (DB-free), integration tests on a separate `ems_test` DB and Redis DB 1, a live-stack pipeline test (`pnpm test:stack`), Playwright e2e in a Compose profile sharing the app's network, and a load-test harness (`pnpm load-test`, cleanup with `pnpm load-test:cleanup`). CI runs checks, integration and gitleaks on every push.
- **Why:** each layer caught bugs the others didn't (body truncation in middleware, stale query races, KumoMTA templating).

## Out of scope

- EMS-PLAN phase 10: real DNS, PTR, Postmaster/SNDS, real warmup, production servers, backups.
- Real contact lists (consent and origin not yet confirmed); fake data only.
- Reply handling and per-brand subscription preferences.

## Regression

- Final sanity (2026-12-09): typecheck, lint, format; 258 unit and 85 integration tests; stack pipeline; 2/2 Playwright specs; production build without warnings; gitleaks clean; CI green on `staging`; a fresh copy of the repo set up and passed everything first try.

## Open / follow-up

- **Production topology:** recommended one central KumoMTA on the app VPS, sending through KumoProxy (`proxy-server`, included in the pinned image) on each of .30–.39, so all 10 servers are sending pairs and one place controls pausing. Alternative: a KumoMTA per server (needs per-pair MTA routing in EMS). To be settled in the production ticket.
- **Register real pairs:** no command or screen yet; the current 10 pairs are seed data.
- **DNS automation:** EMS-PLAN's script for SPF/DKIM/DMARC/MX/tracking records via the DNS provider API.
- **App host:** .40 will not be used; a separate VPS is recommended.
- **Business items (owner):** written bulk-mail permission from Leaseweb, list consent and origin, a real sample CSV.
- **Deploy:** GitHub Actions → GHCR image → SSH deploy to the VPS with `pnpm check:deploy` as the gate.
