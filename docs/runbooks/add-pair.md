# Add or activate a sending pair

A pair = one sending server (IP) + one domain. All 10 are registered at setup as **DRAFT**; they send
nothing until an admin activates them. Order: stage A (pairs 1–4) first, stage B (5–8) after about
2–3 healthy weeks, then pair 9. Pair 10 (.39, the app server) stays in reserve (D11).

## Before activating a pair

1. Server set up: [prod-sending-server.md](prod-sending-server.md), its `--check` shows
   `ALL CHECKS PASSED` (PTR + A record included).
2. On the app server:
   ```sh
   sudo ems dns:verify --domain <domain> --mark-active    # PASS → domain becomes ACTIVE
   sudo ems pairs:list                                     # domain ACTIVE, dkim yes
   ```
3. **Admin → Pairs**: the pair shows "Server reachable".

## Activate

**Admin → Pairs → ⋯ → Activate**. Warmup starts at day 1 (200 emails/day) today and moves up each
night only when yesterday was clean (see the warmup notes on that screen).

## A brand-new pair (another server or domain later)

1. Add a row to `private/pairs.production.json` on your PC (next number, IP, domain; this folder
   is local only, never committed), then upload it: `.\deploy\env-sync.ps1 private`.
2. On the app server:
   ```sh
   sudo ems pairs:register --file private/pairs.production.json --apply
   sudo ems dkim:generate --apply
   sudo ems config
   sudo ems dns:apply --apply
   sudo CERTBOT_EMAIL=<your email> ems certs
   ```
3. Set the PTR in the Leaseweb portal (`sudo ems dns:records --domain <domain>` prints it), set up
   the server, then follow "Before activating" above.
