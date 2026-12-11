# Deploys and rollbacks

**Every push to `main` deploys automatically.** Work on `staging`; merge into `main` when it is
ready. GitHub Actions then: runs CI → builds two images (web, ops) → pushes them to GHCR → logs in to
the app server with the deploy key → `ems-deploy <commit>`:

1. pull the images, unpack the release's config files
2. `pnpm check:deploy` (Google SSO only, https, secrets, topology): stops here if wrong, nothing changed
3. database backup (`/opt/ems/backups/pre-<commit>-<time>.dump`, last 2 kept). Stops with an alert, nothing
   changed, if free disk space is under 2× the last backup (min. 1 GB)
4. migrations
5. regenerate KumoMTA + Nginx config, switch the containers
6. health check (app, Nginx, worker, KumoMTA). **Fails → the previous release is put back and you
   get an alert email.**

## One-time GitHub setup

In the repository on GitHub:

1. **Settings → Environments → New environment** `production` → **Deployment branches and tags:
   Selected branches** → add `main`.
2. In that environment, **Add environment secret**:
   - `DEPLOY_SSH_KEY`: the whole content of `$HOME\.ssh\ems_deploy` from [ssh-keys.md](ssh-keys.md)
     (`Get-Content $HOME\.ssh\ems_deploy -Raw | Set-Clipboard`), then delete that file from your PC.
   - `DEPLOY_HOST`: `82.192.91.39`
   - `DEPLOY_KNOWN_HOSTS`: output of `ssh-keyscan -t ed25519 82.192.91.39` (run in PowerShell)
3. **Settings → Secrets and variables → Actions → Variables → New repository variable**
   `DEPLOY_ENABLED` = `true`. (Until this exists, pushes to `main` only run CI.)
4. `EMS_IMAGE_PREFIX` in `/opt/ems/.env` = `ghcr.io/<owner>/ems` (lowercase owner).

The images stay private in GHCR; the server pulls them with the job's short-lived token, nothing
is stored on the server.

## Roll back

- Fastest, on the server: `sudo ems rollback` (previous release).
- Any older commit: **Actions → Deploy → Run workflow** → paste its full SHA.

Rollback swaps the app; it **never undoes migrations**. That is why every migration must keep
working with the previous release: add columns/tables first, remove old ones in a later release.

## Restore the pre-deploy database backup (last resort)

Only if a migration damaged data. This replaces all data with the backup's.

```sh
sudo ls -lt /opt/ems/backups/                         # pick the dump from before the bad deploy
sudo ems rollback                                     # app back to the release that matches it
sudo ems compose stop web worker
sudo ems compose exec -T postgres \
  sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < /opt/ems/backups/<file>.dump
sudo ems compose start web worker
```

## Changing settings (`/opt/ems/.env`)

Not part of the deploy (secrets never go through GitHub): edit `deploy\.env` and run
`.\deploy\env-sync.ps1 push`. See [settings.md](settings.md).

## Watching a deploy

- GitHub: **Actions → Deploy** (each step's log).
- Server: `sudo ems status`, `sudo ems logs web` / `worker` / `kumomta` / `nginx`.
