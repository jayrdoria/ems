# App server setup (`<app-ip>`) — once

The app server runs EMS (app, worker, PostgreSQL, Redis, Nginx) and the only KumoMTA. Do these in
order. Each block is copy-paste; `<…>` is something you fill in. Claude Code on the server can run
them for you with the prompt in [prod-claude-prompts.md](prod-claude-prompts.md).

Before you start: [ssh-keys.md](ssh-keys.md) (both keys made), and the server's root password.

## 1. Copy the setup files to the server (from your PC)

In PowerShell, inside the repo folder (`git archive` packs only committed files, so your
`deploy\.env` never leaves your PC; never use `scp -r deploy …`):

```powershell
git archive -o "$env:TEMP\ems-setup.tar" HEAD deploy infra docs
scp "$env:TEMP\ems-setup.tar" root@<app-ip>:/root/
ssh root@<app-ip> "mkdir -p /root/ems-setup && tar -xf /root/ems-setup.tar -C /root/ems-setup && rm /root/ems-setup.tar"
```

## 2. Base setup (on the server, as root)

```sh
ssh root@<app-ip>
cd /root/ems-setup/deploy/bootstrap
bash app-server.sh --dry-run --admin-user emsadmin \
  --admin-key "<your id_ed25519.pub line>" --deploy-key "<your ems_deploy.pub line>"
bash app-server.sh --admin-user emsadmin \
  --admin-key "<your id_ed25519.pub line>" --deploy-key "<your ems_deploy.pub line>"
passwd emsadmin        # you type a password (sudo asks for it)
```

It installs Docker, the firewall (22, 80, 443, 25 open), fail2ban, security updates, a 4 GB swap
file, the `emsadmin` and `deploy` users, `/opt/ems` and the `ems` command.

## 3. Lock SSH down

Keep the root session open. In a **new** PowerShell window: `ssh ems-app` must log you in. Then, in
the root session:

```sh
bash app-server.sh --lockdown --admin-user emsadmin
```

From now on: `ssh ems-app`, then `sudo …`.

## 4. Fill in `/opt/ems/.env`

```sh
sudo bash /root/ems-setup/deploy/bootstrap/app-server.sh --generate-secrets   # random secrets, never shown
sudo nano /opt/ems/.env
```

Fill in only these (everything else is already right or generated):

| Key                                    | Value                                                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMS_IMAGE_PREFIX`                     | `ghcr.io/<github owner, lowercase>/ems`                                                                                                                       |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Google Cloud → APIs & Services → Credentials → OAuth client (Web), redirect URI `https://app.<app-domain>/api/auth/callback/google` (same steps as Mailcraft) |
| `GOOGLE_ALLOWED_DOMAINS`               | the company's Google Workspace domain                                                                                                                         |
| `ADMIN_EMAILS`                         | your work email (first admin)                                                                                                                                 |
| `ALERT_SMTP_URL`                       | EMS's own login at the leave system's mail provider: `smtps://<user>:<app password>@<smtp host>:465`                                                          |
| `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO`   | sender address on that account; your mailbox                                                                                                                  |
| `ALERT_EMAIL_FROM_NAME`                | optional sender name shown in the inbox, in double quotes: `"EMS Alerts"`                                                                                     |
| `DNS_PROVIDER_API_TOKEN`               | from [cloudflare-setup.md](cloudflare-setup.md) step 4 (can be added later)                                                                                   |

## 5. GitHub + first deploy

Follow [deploy.md](deploy.md) → "One-time GitHub setup", then merge `staging` into `main` (or run
**Actions → Deploy → Run workflow**). Watch it in the Actions tab; it ends with `deployed <sha>`.

Check on the server:

```sh
sudo ems status          # all containers Up, {"status":"ok"}
```

## 6. Pairs, DKIM keys, DNS, certificates

The real pairs and brands files live only in `private/` on your PC (gitignored). Upload them first,
from PowerShell in the repo folder: `.\deploy\env-sync.ps1 private` (they land in
`/opt/ems/private/`, which `ems` commands see as `private/`).

```sh
sudo ems prod:bootstrap --brands private/brands.production.json            # dry run
sudo ems prod:bootstrap --brands private/brands.production.json --apply
sudo ems pairs:register --file private/pairs.production.json               # dry run
sudo ems pairs:register --file private/pairs.production.json --apply      # 10 pairs, all DRAFT
sudo ems dkim:generate --apply                                            # one key per domain
sudo ems config                                                           # KumoMTA + Nginx from the pairs
sudo ems dns:records                                                      # what will be created (read it once)
sudo ems dns:apply --apply                                                # needs the Cloudflare token
sudo CERTBOT_EMAIL=<your email> ems certs                                 # https for app + 10 tracking hosts
```

`ems certs` needs the A records to resolve, so run it a few minutes after `dns:apply`. Then open
`https://app.<app-domain>` and sign in with Google.

The PTR (reverse DNS) of each IP is set in the **Leaseweb customer portal** (IP → Reverse DNS):
`ems dns:records` prints the exact list at the end. Then `sudo ems dns:verify --mark-active`.

## What runs by itself afterwards

- Every push to `main`: build, deploy, health check, rollback on failure ([deploy.md](deploy.md)).
- Nightly: rollups, health snapshot + warmup gates, blocklist check, retention; every minute: the
  proxy probe; daily 04:15 UTC: KumoMTA log cleanup and a disk-space alert at 75%.
- Certificates renew automatically (certbot timer reloads Nginx).
