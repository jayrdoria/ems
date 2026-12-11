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

## Production

Topology ([ADR-0008](docs/adr/0008-central-kumomta-kumoproxy.md)): the app server (`<app-ip>`)
runs EMS, PostgreSQL, Redis, Nginx and the only KumoMTA; every server runs KumoProxy, so each
pair's mail leaves from its own IP. Login is Google Workspace SSO only.

Real domains, IPs and brand names are never in this repository: docs use placeholders such as
`<app-ip>` and `<domain1>`, and the real values stay in a local `private/` folder
([private-data.md](docs/runbooks/private-data.md)).

- **Setting up the servers (once):** [docs/runbooks/prod-claude-prompts.md](docs/runbooks/prod-claude-prompts.md):
  ready-to-paste Claude Code prompts, in order, built on [ssh-keys](docs/runbooks/ssh-keys.md),
  [cloudflare-setup](docs/runbooks/cloudflare-setup.md), [prod-app-server](docs/runbooks/prod-app-server.md)
  and [prod-sending-server](docs/runbooks/prod-sending-server.md).
- **Deploying:** push to `main` → GitHub Actions → CI, images to GHCR, `ems-deploy` on the app
  server with automatic rollback ([deploy.md](docs/runbooks/deploy.md), [ADR-0009](docs/adr/0009-deploy-and-rollback.md)).
- **Changing production settings:** edit `deploy\.env` (git-ignored) and run
  `.\deploy\env-sync.ps1 push` ([settings.md](docs/runbooks/settings.md)).
- **On the server:** `sudo ems <task>`: `status`, `logs`, `certs`, `config`, `rollback`,
  `pairs:list`, `dns:verify`, `golive:check`, …
- **Going live:** [go-live.md](docs/runbooks/go-live.md) (pair 1 first, then the warmup stages).

Production-only commands (run on the server through `ems`, dry run unless `--apply`):

| Command                                                                   | What                                                          |
| ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `pnpm prod:bootstrap --brands <json> [--apply]`                           | Brands + default warmup plan (35k/day from day 36)            |
| `pnpm pairs:register --file <json> [--apply]`, `pairs:list`               | Register real pairs (domain + IP + hostname), always as DRAFT |
| `pnpm dkim:generate [--apply]`                                            | One DKIM key per sending domain (never overwrites)            |
| `pnpm dns:records` / `dns:verify [--mark-active]` / `dns:apply [--apply]` | DNS records per domain, live check, Cloudflare sync           |
| `pnpm mta:config [--apply]`, `pnpm nginx:config [--apply]`                | KumoMTA and Nginx config generated from the pairs             |
| `pnpm check:deploy [--db]`, `pnpm golive:check`                           | Deploy gate; everything that must be true before real sending |
| `pnpm alert:send --test`                                                  | Test the email alerts                                         |

Locally, the production egress path can be exercised with `docker-compose.proxy.yml` (KumoProxy
containers, strict KumoMTA): see the comment at the top of that file and `pnpm mta:smoke --via-proxy`.
