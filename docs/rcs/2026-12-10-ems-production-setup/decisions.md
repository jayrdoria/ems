# EMS production setup (EMS-PLAN phase 10): decisions

Date: 2026-12-10 · Branch: `staging` · Commits: `1bd3526` (production setup), `e8ef6ce` (test fixtures no longer look like secrets) and the follow-up settings-sync commit · Plan: local ticket `2026-12-10-ems-production-setup` · Architecture: [ADR-0008](../../adr/0008-central-kumomta-kumoproxy.md), [ADR-0009](../../adr/0009-deploy-and-rollback.md)

## Context

- EMS was built and tested locally (previous RCS). This ticket adds everything needed to run it on the real servers: pair registration, DNS, the production KumoMTA path, a production stack, auto-deploy, server setup scripts and step-by-step runbooks.
- The servers were fresh. Server .40 is not available and no extra VPS is bought, so the app has to run on one of the ten sending servers (4 vCPU, ~5.9 GB RAM, 99 GB disk).
- The owner is comfortable with VPS work but new to email infrastructure, and does not hold the Namecheap or Leaseweb accounts. Claude Code runs on the servers through ready-made prompts; the owner types every password and secret.
- Nothing in this ticket touched production or sent real mail; production steps run through the prompts.

## Decisions

### 1. One central KumoMTA on the app server, KumoProxy on every server (D1, D4, ADR-0008)

- **Decision:** the app server (`<app-ip>`) runs the app, worker, PostgreSQL, Redis, Nginx and the only KumoMTA. Every server runs KumoProxy (`proxy-server` from the pinned image) with SOCKS5 username/password, firewalled to the app server, so each pair's mail leaves from its own IP.
- **Why:** one place to pause, one queue, DKIM keys never leave one host, and all ten servers can send.
- **Accepted cost:** the app server is a single point of failure for sending (it already was for data).

### 2. Pair 10 (the app server's own IP) stays in reserve (D11)

- **Decision:** pair 10 (.39, `<domain10>`) is registered and fully set up but kept DRAFT; it is activated only if another pair is down long-term.
- **Why:** 9 pairs at the final warmup stage cover 300k/day, and complaints against the app server's IP could take the dashboard down with it.

### 3. Final warmup stage 35,000/day from day 36 (D7)

- **Decision:** the default plan keeps EMS-PLAN §3.4 up to 30,000/day (day 29) and adds 35,000/day from day 36. The global cap stays 300k/day.
- **Why:** 9 pairs × 35k still cover 300k if one pair is down; the extra step comes after a week at 30k.

### 4. Domain mapping keeps lookalike names apart (D2)

- **Decision:** app domain `<app-domain>`. Stage A: `<domain1>`, `<domain2>`, `<domain3>`, `<domain4>` (.30–.33); stage B: `<domain5>`, `<domain6>`, `<domain7>`, `<domain8>` (.34–.37); stage C: `<domain9>` (.38); reserve: `<domain10>` (.39). Hostnames `mail<N>.<domain>`.
- **Why:** several domains share a name (one name ×3, two names ×2); warming them together looks like domain rotation to filters.

### 5. Pairs, DNS and MTA config are generated, never hand-written

- **Decision:** `pnpm pairs:register` (dry run, all or nothing, never changes an existing pair), `dkim:generate` (never overwrites a key), `dns:records|verify|apply`, `mta:config` and `nginx:config` all read the pair registry. SPF is published on `bounce.<domain>` (the envelope sender) as well as the root and the EHLO name.
- **Why:** about 100 DNS records and per-pair KumoMTA/Nginx files are too many to keep consistent by hand; the generator is tested against a golden zone file.

### 6. Cloudflare DNS with an API token limited to the app server (D3)

- **Decision:** the 11 domains stay at Namecheap; their DNS moves to Cloudflare. EMS writes only records it marks as its own, never deletes, reports conflicts instead of overwriting. The token has DNS Edit + Zone Read, no expiry, and works only from `<app-ip>`.
- **Why:** no manual typing of records; the IP filter makes a leaked token useless elsewhere.

### 7. Mail to the domains goes to the owner's mailbox via Cloudflare Email Routing (D9)

- **Decision:** postmaster@, abuse@, replies and DMARC reports (`dmarc@<app-domain>`) are forwarded to the owner's mailbox; provider complaint loops report to `fbl@bounce.<domain>` so KumoMTA parses them into suppressions.
- **Why:** no mail server to run, nothing lost; the owner has no Workspace admin access for a shared group yet.

### 8. KumoMTA fails closed in production

- **Decision:** strict mode refuses to start if any pair has no proxy, and refuses mail for an unknown pair or a From domain without a DKIM key. The SOCKS5 password is a KumoMTA key source (`{ key_data = … }`); a bare string is read as a file path.
- **Why:** no mail can ever leave from the app server's own IP or unsigned by mistake. Verified with a local proxy stack (`docker-compose.proxy.yml`, `mta:smoke --via-proxy`).

### 9. Pair health: unreachable servers pause and resume themselves (D8)

- **Decision:** the worker probes every KumoProxy each minute; 3 misses pause the pair (kind UNREACHABLE), 10 healthy minutes resume it, at most 3 times a day. Reputation and manual pauses never auto-resume. A daily blocklist check feeds the warmup gate.
- **Why:** a server reboot shouldn't need a human at night; its recipients move to the other pairs and queued mail waits.

### 10. Email alerts through the leave system's mail account (D6)

- **Decision:** alerts (pauses, blocklists, kill switch, silent MTA, failed deploys, full disk) are emailed to the owner through the leave system's SMTP login, never through the sending pairs.
- **Accepted cost:** the two systems share one login; if its password changes, EMS's setting must change too. A separate login for EMS remains the cleaner option.

### 11. Retention sized for the 99 GB disk

- **Decision:** raw events 30 days, message rows 6 months (≈0.5 KB per message, ≈0.4 KB per event → ≈50–60 GB at full volume). Before message rows are deleted, each campaign's status counts and unique opens/clicks are frozen on `campaign.message_stats`.
- **Why:** 60 days of events plus 13 months of messages would not fit; without the freeze, old campaigns would have lost their numbers.

### 12. Push to main deploys, with automatic rollback (ADR-0009)

- **Decision:** GitHub Actions runs CI, builds `ems-web` and `ems-ops` images, pushes them to GHCR and calls `ems-deploy <sha>` over SSH as a `deploy` user whose key can only start a deploy. The deploy checks the environment, backs up the database, migrates, regenerates config, switches and health-checks; a failed check puts the previous release back and emails an alert. Nothing deploys until `DEPLOY_ENABLED=true`.
- **Why:** one-person team; deploys must be push-button and safe. Verified in a Docker-in-Docker sandbox laid out like the server, which also found a mount bug that was fixed.
- **Accepted cost:** rollback never reverts migrations, so every migration must work with the previous release.

### 13. Production settings stay out of GitHub; one command syncs them

- **Decision:** `/opt/ems/.env` is the real file; the owner keeps a working copy in `deploy/.env` (ignored by git and Docker builds). `.\deploy\env-sync.ps1 push` uploads it; the server shows the changed setting names only, runs the deploy check, asks, backs up, installs it as `600 root` and restarts what uses it. A changed database password is refused once the database exists.
- **Why:** secrets in GitHub would be readable by anyone who can change the workflow; the owner wanted settings changes to be easy.
- **Follow-up (2026-12-11):** a settings change restarts only the app services (web, worker, KumoMTA, KumoProxy), never Postgres; Postgres and Redis receive only their own settings instead of the whole file. Setup files go to a server with `git archive` (committed files only), because a plain folder copy would carry `deploy/.env`; the setup scripts refuse to run if they find one.

### 14. Servers: keys and passwords both stay on (D10, changed during setup)

- **Decision:** the setup scripts install the admin key, firewall, fail2ban and security updates. The planned SSH lockdown (keys only, no root) was skipped at the owner's request because others still log in with the root password; `--lockdown` stays available.
- **Accepted cost:** password guessing is only slowed by fail2ban, so the root password must be long and random.

### 15. Off-server backups deferred (D5)

- **Decision:** for now only the pre-deploy database dumps on the same disk; `golive:check` warns about it.
- **Accepted cost:** losing the disk would lose the suppression list. To be set up before the first real campaign.
- **Follow-up (2026-12-11):** only the last 2 pre-deploy dumps are kept (owner's choice), and the deploy stops with an alert, before changing anything, when free disk space is under twice the last dump (at least 1 GB).

### 16. CI runs once per release, not on every staging push

- **Decision (2026-12-11):** pushes to `staging` no longer start CI; the Deploy workflow (push to `main`) runs the full CI first and deploys only when it passes. CI can still be run by hand on any branch.
- **Why:** the same checks ran twice per release; the owner releases `staging` to `main` with a fast-forward, so the commit that deploys is the one that was checked.
- **Accepted cost:** a failing check shows up at release time instead of right after the push; nothing is deployed, and the fix goes to `staging` and is released again.

### 17. Real domains, IPs and brand names stay out of the public repository

- **Decision (2026-12-11):** the repository stays public, but no committed file names the real domains, server IPs, hostnames, brands or company. Docs use placeholders (`<app-ip>`, `<domainN>`, Brand A); code and tests use reserved example values. The real values live in a gitignored `private/` folder on the owner's PC and in `/opt/ems/private/` on the app server (`env-sync.ps1 private`). A pre-commit hook and a CI check (list in a GitHub secret) refuse them coming back.
- **Accepted cost:** older commits still contain them (history not rewritten, owner's call); they become public anyway once DNS, reverse DNS and email headers are live.

### 18. Weekly reboot window and a real proxy login check

- **Decision (2026-12-11):** every server reboots only when an installed update needs it, in a weekly window on Sunday (sending servers 02:00–02:45 UTC, 5 minutes apart; app server 03:30 UTC), so no two servers restart together. The pair probe and `golive:check` now log in to each KumoProxy with the app server’s password (SOCKS5 username/password), so a mistyped password on a sending server shows as a failed probe instead of failed sends.
- **Accepted cost:** a pair can be unreachable for a minute or two during its reboot; the probe only pauses after 3 missed minutes.

## Out of scope

- Running anything on the real servers from the development session; DNS, PTR and Leaseweb changes (done through prompts and by the account holder).
- Real sends and real list imports; the brand split between pairs (OQ-7).
- A standby app server.

## Regression

- Before the first push: typecheck, lint, format; 355 unit and 101 integration tests; `mta:smoke` and `test:stack` on the normal stack; `mta:smoke --via-proxy`; 2/2 Playwright specs; production build without new warnings; shellcheck and actionlint clean; gitleaks clean; the production stack booted locally; deploy and automatic rollback in a sandbox; both setup scripts idempotent on a fresh Ubuntu 24.04. CI green on `staging`.
- During server setup: a GitGuardian alert on fake test passwords led to fixtures generated at runtime; Claude on the server found the deploy user's `.ssh` folder owned by root (fixed in the script).

## Open / follow-up

- Account holder: Namecheap nameservers for the 11 domains, Leaseweb reverse DNS for the 10 IPs.
- Next setup steps: GitHub environment + first deploy, then pairs/DNS/https, the 9 sending servers, the go-live check.
- Business, before real sending: Leaseweb's written OK for email marketing, list origin and consent, brand Reply-To and postal address (OQ-8), off-server backups (D5).
- Later: a separate SMTP login for alerts; consider SSH lockdown or office-IP-only password logins.
