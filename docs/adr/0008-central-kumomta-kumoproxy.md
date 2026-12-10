# ADR-0008: Production topology: one central KumoMTA, KumoProxy on every sending server

- Status: accepted
- Date: 2026-12-10

## Context

- EMS-PLAN D-4 planned a KumoMTA node on each of 10 sending servers plus an app host on 82.192.91.40.
  Server .40 is not available, and no separate VPS will be bought: the app has to run on one of
  82.192.91.30–.39 (4 vCPU, ~5.9 GB RAM, 99 GB disk each).
- Pausing a pair, the kill switch and campaign cancel all call KumoMTA's admin API (ADR-0001).
  With 10 KumoMTA nodes, every control action and every DKIM key would have to be spread over 10
  hosts, and the EMS would need per-pair MTA routing.
- The pinned image (`2026.09.29-b90d8bc1`) ships `proxy-server` (KumoProxy), a SOCKS5 proxy built
  for exactly this: kumod keeps the queues and makes the SMTP conversation, the proxy only opens the
  TCP connection from its own IP. Checked on the image (2026-12-10): `--proxy-config` Lua mode with
  `kumo.start_proxy_listener` (`use_tls`, `require_auth`) and the `proxy_server_auth_rfc1929`
  (username/password) event; kumod egress sources accept `socks5_proxy_server`,
  `socks5_proxy_source_address`, `socks5_proxy_username` / `socks5_proxy_password`.

## Decision

- **App server = .39.** It runs the app, worker, PostgreSQL, Redis, Nginx/TLS and the **only**
  KumoMTA. Its app domain (`extremetop.site`) never sends mail.
- **Every server (.30–.39) runs KumoProxy**, firewalled to accept the app server only, with SOCKS5
  username/password auth on top. Each pair's egress source in KumoMTA points at its server's proxy
  and binds that server's IP as the source address; EHLO is `mail<N>.<domain>`, matching the PTR.
- **Pair 10 (.39, the app server) is registered but kept in reserve** (DRAFT). 9 pairs at the final
  warmup stage of 35,000/day cover 300k/day; pair 10 is activated only if another pair is down for
  a long time, so the app server's IP normally carries no complaint risk.
- **Inbound bounces and complaints** (`bounce.<domain>` MX → `mx.<app domain>`) arrive at the
  central KumoMTA on port 25 (ADR-0003 unchanged, only the host moves).
- **Fail closed:** in production the KumoMTA policy refuses to start if any pair's source has no
  proxy, so no mail can leave from the app server's IP by accident.
- Pair-to-IP/domain mapping (stages never mix lookalike names): stage A 1 .30 fortuner.world,
  2 .31 spresso.fit, 3 .32 santafe.fit, 4 .33 starex.world; stage B 5 .34 wigo.live, 6 .35 juke.fit,
  7 .36 spresso.life, 8 .37 starex.ink; stage C 9 .38 santafe.ink, 10 .39 spresso.site (reserve).

## Consequences

- One place to pause, one queue, one set of DKIM keys (they never leave the app server).
- The app server is a single point of failure for all sending (it already was for data). Off-server
  backups are a pre-campaign follow-up.
- Every SMTP command crosses the proxy hop; all servers are in the same /24 at one provider, so the
  added latency is small.
- SOCKS5 traffic between the app server and the proxies is not encrypted by KumoProxy unless TLS is
  enabled on the listener; mail to recipients still uses STARTTLS end to end (kumod ↔ recipient MX).
  Firewall + auth are the controls.
- If a proxy is unreachable, the EMS pauses that pair (its new recipients move to healthy pairs) and
  resumes it after 10 healthy minutes; mail already queued in KumoMTA waits.
- Alternative kept as fallback: a KumoMTA node per server (EMS-PLAN D-4 original). Needs per-pair
  inject URLs, per-node DKIM keys and per-node admin calls.

## Verified locally (2026-12-10, phase 4)

- `docker-compose.proxy.yml` runs 4 KumoProxy containers (`proxy-server --proxy-config`, auth
  required) and KumoMTA in strict mode with config from `pnpm mta:config --apply`.
  `pnpm mta:smoke --via-proxy` passes all 6 mock patterns, DKIM verifies, and the receiver only saw
  the proxy's IP.
- `socks5_proxy_password` is a KumoMTA key source: it must be `{ key_data = "..." }`. A bare
  string is read as a file path, and the proxy then logs "failed to read password auth: early eof".
- Strict mode refuses an unknown tenant, a From domain without a DKIM key, and (at startup,
  `kumod --validate`) a pair without a proxy.
- Stopping one proxy container paused its pair (kind UNREACHABLE) within 2½ minutes; starting it
  again resumed the pair after 10 healthy minutes.
- Generated files reload without a restart: `mta:config --apply` calls
  `/api/admin/bump-config-epoch` (granted to the `ems-app` group in `acl.toml`).
