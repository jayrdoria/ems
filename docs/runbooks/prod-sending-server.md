# Sending server setup (82.192.91.30 – .38) — once per server

A sending server only runs **KumoProxy**: KumoMTA on the app server connects to it, and the
connection to the recipient's mail server leaves from this server's IP. No EMS code, no database,
no deploys. Only the app server may reach the proxy (firewall + password).

| IP           | Hostname (`--hostname`) | Pair | Stage            |
| ------------ | ----------------------- | ---- | ---------------- |
| 82.192.91.30 | mail1.fortuner.world    | 1    | A                |
| 82.192.91.31 | mail2.spresso.fit       | 2    | A                |
| 82.192.91.32 | mail3.santafe.fit       | 3    | A                |
| 82.192.91.33 | mail4.starex.world      | 4    | A                |
| 82.192.91.34 | mail5.wigo.live         | 5    | B                |
| 82.192.91.35 | mail6.juke.fit          | 6    | B                |
| 82.192.91.36 | mail7.spresso.life      | 7    | B                |
| 82.192.91.37 | mail8.starex.ink        | 8    | B                |
| 82.192.91.38 | mail9.santafe.ink       | 9    | C                |
| 82.192.91.39 | mail10.spresso.site     | 10   | reserve (D11) \* |

\* .39 is the app server: its proxy is part of the app stack; do not run this script there.

Do the app server first ([prod-app-server.md](prod-app-server.md)): you need its
`KUMO_PROXY_PASSWORD` here.

## 1. Copy the setup files (from your PC, in the repo folder)

```powershell
ssh root@82.192.91.30 "mkdir -p /root/ems-setup"
scp -r deploy infra docs root@82.192.91.30:/root/ems-setup/
```

## 2. Setup (on the server, as root)

```sh
ssh root@82.192.91.30
cd /root/ems-setup/deploy/bootstrap
bash sending-server.sh --ip 82.192.91.30 --hostname mail1.fortuner.world --app-ip 82.192.91.39 \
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
sudo bash /root/ems-setup/deploy/bootstrap/sending-server.sh --check --ip 82.192.91.30 --hostname mail1.fortuner.world
```

`ALL CHECKS PASSED` once the PTR (Leaseweb portal) and the A record (`ems dns:apply`) exist; before
that, those two lines show WARNING and everything else must be ok. On the app server, the pair's
row in **Admin → Pairs** shows "Server reachable" within a minute.
