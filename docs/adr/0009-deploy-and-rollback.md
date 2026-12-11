# ADR-0009: Deploys and rollbacks

- Status: accepted
- Date: 2026-12-10

## Context

- One app server runs everything stateful; one developer; deploys must be push-button and safe.
- Owner's direction: GitHub Actions on push to `main`, images in GHCR, SSH deploy as a restricted
  user, `pnpm check:deploy` + migrations + health check + automatic rollback, GitHub-hosted runner
  (no self-hosted runner on the server).

## Decision

- **Two images per commit**, tagged with the full SHA: `ems-web` (standalone Next.js) and `ems-ops`
  (worker, every CLI, Prisma migrations). The ops image also carries `deploy/` and `infra/`; the
  server unpacks them from the image, so it never needs git or repository access.
- **Workflow** (`.github/workflows/deploy.yml`): CI (reused via `workflow_call`) → build + push →
  SSH to `deploy@app server` with the commit SHA. The job's short-lived `GITHUB_TOKEN` is passed on
  stdin for `docker login`, so no registry credential is stored on the server. Environment
  `production` (main only) holds the SSH key, host and known_hosts. Nothing deploys until the
  repository variable `DEPLOY_ENABLED` is `true`. One deploy at a time, never cancelled midway.
- **Restricted key:** the deploy user's key has a forced command (`ems-deploy-ssh`) that accepts only
  a 40-character SHA or `rollback`; sudo allows exactly that one command.
- **`ems-deploy <sha>`:** pull (only if missing) → unpack → `check:deploy` (stop, nothing changed)
  → `pg_dump` (last 2 kept; stops with an alert if free disk < 2× the last dump) → `prisma migrate deploy` → `mta:config` + `nginx:config` → switch
  containers → health check (web `/api/health`, `nginx -t`, https through Nginx, worker and KumoMTA
  running) → on failure put the previous release back and send an alert.
- **Migrations are never reverted.** Every migration must work with the previous release
  (expand, then contract in a later release).
- KumoMTA/KumoProxy policy files are copied in place to `/opt/ems/infra` (stable path, folder
  mounts) and reloaded with a config-epoch bump, so most deploys do not restart KumoMTA.

## Consequences

- A broken release is live for at most the health-check window (~90 s), then the previous one is
  back. Verified in a Docker-in-Docker sandbox laid out like the server (2026-12-10).
- A bad migration needs the documented restore from the pre-deploy dump (`docs/runbooks/deploy.md`).
- First deploy needs the one-time GitHub setup and a filled `/opt/ems/.env`; until then `main`
  only runs CI.
