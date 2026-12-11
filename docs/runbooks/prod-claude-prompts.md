# Ready-to-paste Claude Code prompts for the servers

Claude Code runs **on the server** and does the setup with you. Each prompt below is pasted as a
whole into a Claude Code session on that server. Claude stops and asks you before anything that is
hard to undo, and you type every password and secret yourself.

Order: **P0 (your PC) → P1 → P2 (app server) → GitHub ([deploy.md](deploy.md)) → P3 (app server) →
P4 (each sending server) → P5 (app server, go-live check)**.

## P0 — On your PC first

1. Make both SSH keys: [ssh-keys.md](ssh-keys.md).
2. Copy the setup files to the server with `git archive` (committed files only, so `deploy\.env`
   never leaves your PC; never `scp -r deploy …`): the three commands in
   [prod-sending-server.md](prod-sending-server.md) step 1, with the server's IP.
3. Log in (`ssh root@<app-ip>`) and install Claude Code there:
   `curl -fsSL https://claude.ai/install.sh | bash` (see the Claude Code docs if this changed), then
   run `claude` inside `/root/ems-setup`.

## Guardrails (included in every prompt below)

```text
Rules for this whole session:
- Never print, echo, cat, copy or commit a secret: no `cat .env`, no `grep PASSWORD`, no `env`.
  To check that a key is set, use: grep -c '^KEY=.' <file>   (prints 1 or 0).
- Never ask me to paste a password, token or private key into this chat. When one is needed, tell me
  the exact command to run myself in my own terminal.
- Never send email, never inject mail into KumoMTA, never activate a sending pair, never turn the
  kill switch off.
- Before anything hard to undo, stop and ask me first: enabling the firewall, the --lockdown step,
  DNS changes (dns:apply --apply), database migrations on a non-empty database, deleting files,
  volumes or containers, rebooting.
- Keep my current SSH session open. Before any SSH change, I must confirm that a new login with my
  key works in a separate terminal.
- Run every script with --dry-run first when it has one, show me the summary, then run it for real.
- Explain each step in one plain sentence (I am new to email infrastructure).
- End with the verification block and its real output.
```

---

## P1 — App server, base setup (as root, before GitHub)

Fill in `<…>` before pasting. Your public keys are the `.pub` lines from [ssh-keys.md](ssh-keys.md).

```text
You are setting up the EMS app server (<app-ip>, Ubuntu 24.04). The setup files are in
/root/ems-setup (the repo's deploy/ and infra/ folders). Follow docs/runbooks/prod-app-server.md
steps 2–4 exactly, using deploy/bootstrap/app-server.sh. Admin user: emsadmin.
My public key: <paste your id_ed25519.pub line>
GitHub deploy public key: <paste your ems_deploy.pub line>

<paste the guardrails block here>

Steps:
1. Read deploy/bootstrap/app-server.sh and lib.sh, and tell me in 5 bullets what they will change.
2. Run app-server.sh with --dry-run, show the summary, ask me, then run it for real.
3. Tell me to run `passwd emsadmin` myself, and to test `ssh emsadmin@<app-ip>` with my key in a
   new terminal. Wait until I confirm it works.
4. Ask me, then run app-server.sh --lockdown --admin-user emsadmin.
5. Run app-server.sh --generate-secrets.
6. Tell me which keys I still have to fill in /opt/ems/.env myself (with `sudo nano /opt/ems/.env`),
   from the table in prod-app-server.md step 4. Do not open the file yourself.

Verification (run and show the output):
- sudo ufw status verbose
- sudo sshd -T | grep -Ei '^(permitrootlogin|passwordauthentication)'
- docker --version && docker compose version
- ls -l /opt/ems /opt/ems/bin && test -L /usr/local/bin/ems && echo "ems command ok"
- for k in AUTH_SECRET POSTGRES_PASSWORD REDIS_PASSWORD MTA_INJECT_PASSWORD MTA_WEBHOOK_SECRET KUMO_PROXY_PASSWORD TOKEN_SIGNING_SECRET; do printf '%s ' $k; sudo grep -c "^$k=." /opt/ems/.env; done
Expected: firewall active with 22 (LIMIT), 80, 443, 25 and 5000 from 172.16.0.0/12; permitrootlogin no;
passwordauthentication no; Docker and Compose v2 versions printed; every secret prints 1.
```

## P2 — After you filled in `/opt/ems/.env` (as emsadmin, `sudo` allowed)

```text
You are on the EMS app server (<app-ip>). I filled in /opt/ems/.env. Check it without showing
any value, then get it ready for the first deploy.

<paste the guardrails block here>

Steps:
1. For each of EMS_IMAGE_PREFIX AUTH_GOOGLE_ID AUTH_GOOGLE_SECRET GOOGLE_ALLOWED_DOMAINS ADMIN_EMAILS
   ALERT_SMTP_URL ALERT_EMAIL_TO, print the key name and `grep -c '^KEY=.'` (1 = filled).
2. Check `sudo stat -c '%a %U' /opt/ems/.env` is "600 root".
3. Tell me to do "One-time GitHub setup" in docs/runbooks/deploy.md (I do it in the browser), then
   to merge staging into main. Wait for me.
4. After I say the GitHub Deploy run finished, run `sudo ems status` and explain the result.
   If the deploy failed, show `sudo ems compose logs --tail 100 web` and explain the cause.

Verification:
- sudo ems status          (all containers Up; last line {"status":"ok"})
- cat /opt/ems/current/TAG  (the commit GitHub deployed)
```

## P3 — App server: pairs, DKIM keys, DNS, certificates (as emsadmin)

Needs: the first deploy done, Cloudflare set up ([cloudflare-setup.md](cloudflare-setup.md)),
`DNS_PROVIDER_API_TOKEN` filled in by you, and the private pairs/brands files uploaded from your PC
(`.\deploy\env-sync.ps1 private`).

```text
You are on the EMS app server (<app-ip>), first release deployed. Follow
docs/runbooks/prod-app-server.md step 6 (ems prod:bootstrap … ems certs).

<paste the guardrails block here>

Steps (dry run first wherever the command has one; show me the output; ask before every --apply):
1. sudo ems prod:bootstrap --brands private/brands.production.json   → then --apply
2. sudo ems pairs:register --file private/pairs.production.json      → then --apply (10 pairs, DRAFT)
3. sudo ems dkim:generate                                            → then --apply
4. sudo ems config
5. sudo ems dns:records    (explain the table to me in plain words: what each record type is for)
6. sudo ems dns:apply      → show create/update/conflict counts → ask me → --apply
   For any "conflict", tell me what to delete in the Cloudflare dashboard; do not work around it.
7. Wait 5 minutes, then ask me for my email for certificate notices and run
   sudo CERTBOT_EMAIL=<my email> ems certs
8. Print the PTR list from `sudo ems dns:records` and tell me to set each one in the Leaseweb portal
   (IP → Reverse DNS). I do this myself.

Verification:
- sudo ems pairs:list                 (10 pairs, DRAFT, dkim yes)
- sudo ems dns:verify                 (DNS records PASS; PTR lines FAIL until Leaseweb has them)
- curl -sI https://app.<app-domain>/login | head -1      (HTTP/2 200)
- curl -s -o /dev/null -w '%{http_code}\n' https://track.<domain1>/login   (404: tracking hosts never serve the login page)
```

## P4 — Each sending server (as root, then emsadmin)

Run once per server (.30 – .38). Fill in the IP and hostname from the table in
[prod-sending-server.md](prod-sending-server.md). Copy the files first with the `git archive`
commands in its step 1 (never `scp -r deploy …`: it would copy your `deploy\.env`).

```text
You are setting up an EMS sending server: IP <ip1>, hostname mail1.<domain1>
(you fill in both from private/servers.md before pasting).
It only runs KumoProxy for the app server <app-ip>. Setup files: /root/ems-setup. Follow
docs/runbooks/prod-sending-server.md exactly, using deploy/bootstrap/sending-server.sh.
Admin user: emsadmin. My public key: <paste your id_ed25519.pub line>

<paste the guardrails block here>

Steps:
1. Read sending-server.sh and lib.sh; tell me in 3 bullets what they change.
2. Run it with --dry-run, show the summary, ask me, then run it for real.
3. Tell me to run `bash /opt/kumo-proxy/set-password.sh` myself (the password is KUMO_PROXY_PASSWORD
   from the app server; I look it up there myself). Wait for me.
4. Tell me to run `passwd emsadmin` myself and test `ssh emsadmin@<IP>` with my key in a new
   terminal. Wait until I confirm, then ask me and run --lockdown --admin-user emsadmin.
5. Run the --check command and explain each line.

Verification:
- sudo bash /root/ems-setup/deploy/bootstrap/sending-server.sh --check --ip <IP> --hostname <hostname>
Expected: IP on this server, port 25 open, KumoProxy listening, firewall active: ok. PTR and A record
lines are ok once DNS and the Leaseweb PTR are done (WARNING before that is expected).
Then on the app server, Admin → Pairs shows this pair as "Server reachable".
```

## P5 — Go-live check (app server, as emsadmin)

```text
You are on the EMS app server. Run the go-live check and walk me through what is still missing.
Follow docs/runbooks/go-live.md "Before the first real email".

<paste the guardrails block here>

Steps:
1. sudo ems golive:check — show the output.
2. For every FAIL, explain in one sentence what it means and the exact step (runbook + command) that
   fixes it. Do not fix DNS, PTR or anything in a browser yourself; tell me.
3. Stop there. Activating pair 1 and the first real send are done by me in the dashboard.

Verification:
- sudo ems golive:check     (ends with "READY for pair 1" or a list of what blocks it)
```
