# EMS: internal email marketing system

Sends opt-in marketing email for the company's brands from our own servers: CSV import →
template → campaign → KumoMTA (one IP + one domain per "pair", with warmup caps) → tracked
deliveries, bounces, complaints, opens, clicks and unsubscribes → dashboard.

- Plan and decisions: [`EMS-PLAN.md`](EMS-PLAN.md)
- Architecture: [`docs/architecture.md`](docs/architecture.md) and ADRs in [`docs/adr/`](docs/adr/)
- Security checklist: [`docs/security.md`](docs/security.md)
- Runbooks: [`docs/runbooks/`](docs/runbooks/) (pause a pair, complaint spike, blocklist hit,
  DKIM rotation)
- Load test results: [`docs/load-test.md`](docs/load-test.md)

Stack: Next.js 15 (App Router) · React 19 · TypeScript · Tailwind 4 + shadcn/ui · TanStack Query ·
Zustand · PostgreSQL 16 + Prisma 6 · Redis 7 + BullMQ · Auth.js v5 (Google Workspace SSO,
break-glass password) · KumoMTA · Docker Compose. Node 22 runs **only in Docker**.

## First run (local)

Needs Docker Desktop (or Docker Engine with Compose v2) and `openssl`. Nothing else: no Node on
the host.

```sh
sh scripts/init-env.sh you@example.com     # creates .env with random local secrets
docker compose up -d                       # app, worker, postgres, redis, mailpit, kumomta, mock receiver
docker compose logs -f app                 # first start installs packages (~1-2 min); wait for "Ready"
docker compose exec app pnpm db:deploy     # create the schema
docker compose exec app pnpm db:seed       # brands, 10 pairs (4 active), warmup plans, 2 lists, templates
printf '%s' 'choose-a-12+-char-password' | \
  docker compose exec -T app pnpm user:password --email you@example.com --create --role ADMIN
```

Open <http://localhost:3000> and sign in with that email and password. (Password login is on
automatically while Google SSO is not configured.)

| URL                           | What                                              |
| ----------------------------- | ------------------------------------------------- |
| <http://localhost:3000>       | EMS                                               |
| <http://localhost:8025>       | Mailpit: every message the mock receiver accepted |
| <http://localhost:8090/stats> | Mock receiver counters                            |

**No real mail leaves your machine.** KumoMTA relays everything to the mock receiver
(`KUMO_SMARTHOST`). The mock answers by recipient local part: `bounce-hard*`, `bounce-soft*`,
`defer*`, `complain*`, `oob*`, `load*` (accepted, not copied to Mailpit), anything else accepted
and copied to Mailpit.

To send test emails from the UI, an admin adds inboxes under **Admin → Settings → Test-send
inboxes** (any address works locally, since everything lands in Mailpit).

### Google SSO locally (optional)

Create an OAuth client (Web) in Google Cloud with redirect URI
`http://localhost:3000/api/auth/callback/google`, then set `AUTH_GOOGLE_ID`,
`AUTH_GOOGLE_SECRET` and `GOOGLE_ALLOWED_DOMAINS` in `.env` and `docker compose up -d`.

## Everyday commands

All `pnpm` commands run inside the container: `docker compose exec app pnpm <script>`.

| Command                                                          | What                                                                                                                                   |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint` · `pnpm typecheck` · `pnpm format:check`             | Static checks                                                                                                                          |
| `pnpm test`                                                      | Unit tests (no DB)                                                                                                                     |
| `pnpm test:int`                                                  | Integration tests (separate `ems_test` DB + Redis DB 1, reset each run)                                                                |
| `pnpm test:stack`                                                | Pipeline test against the running stack: campaign → KumoMTA → mock receiver → webhook → events, suppressions, stats, recipient headers |
| `sh scripts/e2e-ui.sh` (host)                                    | Playwright browser tests (operator happy path + admin screens) in the `e2e` Compose profile                                            |
| `pnpm mta:smoke`                                                 | KumoMTA checks: inject, DKIM, all mock patterns, webhook                                                                               |
| `pnpm load-test --recipients 300000 [--mode a] [--reset-health]` | Load test (see `docs/load-test.md`)                                                                                                    |
| `pnpm db:migrate` / `pnpm db:deploy` / `pnpm db:seed`            | Schema changes / apply / seed (`-- --size large` = 300k contacts, 1M events)                                                           |
| `pnpm job rollup\|partitions\|retention`                         | Run a maintenance job now (the worker schedules them daily)                                                                            |
| `pnpm user:password --email x [--create --role ADMIN]`           | Break-glass: set a password (read from stdin)                                                                                          |
| `pnpm check:deploy`                                              | Production environment gate (see below)                                                                                                |

## Layout

```
src/app/(dashboard)/   signed-in pages: dashboard, campaigns, lists, imports, suppressions, templates, admin/*
src/app/api/v1/        REST API; every handler wrapped in apiRoute (auth, roles, rate limit, Zod, CSRF)
src/app/u/[token]/     public unsubscribe page          src/app/login/  sign-in
src/server/            domain logic: campaigns, dispatch, events, import, mail, pairs, stats, warmup, security
src/components/ src/hooks/ src/stores/   UI, TanStack Query hooks, Zustand stores
workers/               background worker: imports, dispatch, inject, MTA events, tracking, scheduled jobs
infra/kumomta/         KumoMTA policy (one file for local and production)
infra/mock-receiver/   local stand-in for recipient mail servers
prisma/                schema, migrations (monthly event partitions), seed
tests/                 integration, e2e (Playwright), load results
```

## Production (later: EMS-PLAN phase 10)

Not part of the local build: DNS (SPF, DKIM, DMARC), PTR, Postmaster Tools, real warmup, server
hardening, backups. Before any deploy:

1. Fill the production `.env` (https URLs, Google SSO, `KUMO_SMARTHOST` empty, ideally
   `DASHBOARD_IP_ALLOWLIST`), then run `pnpm check:deploy`. It must pass.
2. Go through [`docs/security.md`](docs/security.md) → "Before each production deploy".
3. Keep the runbooks at hand for the first weeks of warmup.
