# Sending server setup (`<ip1>`–`<ip9>`) — once per server

A sending server only runs **KumoProxy**: KumoMTA on the app server connects to it, and the
connection to the recipient's mail server leaves from this server's IP. No EMS code, no database,
no deploys. Only the app server may reach the proxy (firewall + password).

Real IPs and hostnames: `private/servers.md` on your PC (placeholders explained in
[private-data.md](private-data.md)).

| IP         | Hostname (`--hostname`) | Pair | Stage            |
| ---------- | ----------------------- | ---- | ---------------- |
| `<ip1>`    | `mail1.<domain1>`       | 1    | A                |
| `<ip2>`    | `mail2.<domain2>`       | 2    | A                |
| `<ip3>`    | `mail3.<domain3>`       | 3    | A                |
| `<ip4>`    | `mail4.<domain4>`       | 4    | A                |
| `<ip5>`    | `mail5.<domain5>`       | 5    | B                |
| `<ip6>`    | `mail6.<domain6>`       | 6    | B                |
| `<ip7>`    | `mail7.<domain7>`       | 7    | B                |
| `<ip8>`    | `mail8.<domain8>`       | 8    | B                |
| `<ip9>`    | `mail9.<domain9>`       | 9    | C                |
| `<app-ip>` | `mail10.<domain10>`     | 10   | reserve (D11) \* |

\* .39 is the app server: its proxy is part of the app stack; do not run this script there.

Do the app server first ([prod-app-server.md](prod-app-server.md)): you need its
`KUMO_PROXY_PASSWORD` here.

## 1. Copy the setup files (from your PC, in the repo folder)

`git archive` packs only committed files, so your `deploy\.env` (all production secrets) never
leaves your PC. Never use `scp -r deploy …`: it would copy that file too (the setup scripts refuse
to run if they find it).

```powershell
git archive -o "$env:TEMP\ems-setup.tar" HEAD deploy infra docs
scp "$env:TEMP\ems-setup.tar" root@<ip1>:/root/
ssh root@<ip1> "mkdir -p /root/ems-setup && tar -xf /root/ems-setup.tar -C /root/ems-setup && rm /root/ems-setup.tar"
```

## 2. Setup (on the server, as root)

```sh
ssh root@<ip1>
cd /root/ems-setup/deploy/bootstrap
bash sending-server.sh --ip <ip1> --hostname mail1.<domain1> --app-ip <app-ip> \
  --admin-user emsadmin --admin-key "<your id_ed25519.pub line>"
passwd emsadmin
```

## 3. The proxy password (you type it; it is not shown)

Read it on the app server in your own terminal: `ssh ems-app`, then
`sudo grep ^KUMO_PROXY_PASSWORD= /opt/ems/.env`. Then on this server:

```sh
bash /opt/kumo-proxy/set-password.sh
```

## 4. Lock SSH down

New PowerShell window: `ssh ems-30` must work. Then, as root on the server:

```sh
bash sending-server.sh --lockdown --admin-user emsadmin
```

## 5. Check

```sh
sudo bash /root/ems-setup/deploy/bootstrap/sending-server.sh --check --ip <ip1> --hostname mail1.<domain1>
```

`ALL CHECKS PASSED` once the PTR (Leaseweb portal) and the A record (`ems dns:apply`) exist; before
that, those two lines show WARNING and everything else must be ok. On the app server, the pair's
row in **Admin → Pairs** shows "Server reachable" within a minute.

## Automatic reboots

Security updates install by themselves; a few only take effect after a reboot. The setup script
adds a weekly reboot window that reboots **only when an update asked for it** (otherwise nothing
happens): Sunday from 02:00 UTC, 5 minutes apart per server (`.30` 02:00 … `.38` 02:40), the app
server last at 03:30 UTC. KumoProxy and the app containers start again by themselves.

Servers set up before this existed get it with (as root or with sudo, setup files copied):

```sh
bash /root/ems-setup/deploy/bootstrap/sending-server.sh --auto-reboot --ip <ipN>
bash /root/ems-setup/deploy/bootstrap/app-server.sh --auto-reboot          # app server
```

Check: `systemctl list-timers ems-reboot-if-needed.timer` shows the next run. Never run
`do-release-upgrade` (the servers stay on Ubuntu 24.04).
