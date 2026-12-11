# Private data: real domains, server IPs and brand names

The repository is public, so it never contains the real sending domains, the app domain, the
server IPs, the `mailN.<domain>` hostnames or the brand and company names. Docs use placeholders;
code and tests use reserved example values (`203.0.113.x`, `pairN.example.test`, Brand A / Brand B).

| Placeholder                    | Meaning                                                   |
| ------------------------------ | --------------------------------------------------------- |
| `<app-ip>`, `<app-domain>`     | the app server's IP and the dashboard's domain            |
| `<ip1>` … `<ip10>`             | the sending servers' IPs, by pair number                  |
| `<domain1>` … `<domain10>`     | the sending domains, by pair number (`mail1.<domain1>` …) |
| `<server-network>`, `<route>`  | the hosting provider's address block                      |
| `<ns1>`, `<ns2>`               | the Cloudflare nameservers assigned to the account        |
| Brand A / Brand B (`brand-a`…) | the two brands                                            |

## Where the real values live

- **On the owner's PC:** `private/` in the repo folder (gitignored, never in a Docker image):
  - `servers.md`: every placeholder → real value, plus ready-to-paste setup commands per server
  - `pairs.production.json`, `brands.production.json`: the real pairs and brands
    (examples with fake values: `deploy/pairs.example.json`, `deploy/brands.example.json`)
  - `patterns.txt`: the values that must never be committed (used by the guard below)
- **On the app server:** `/opt/ems/private/` (root only), uploaded with `.\deploy\env-sync.ps1 private`.
  `ems` commands see it as `private/`, e.g. `sudo ems pairs:register --file private/pairs.production.json`.
- Production settings (`/opt/ems/.env`, local copy `deploy\.env`) hold the app domain and IP too;
  they were never in the repository.

## The guard

- **Local:** `.githooks/pre-commit` refuses a commit while a tracked file contains a value from
  `private/patterns.txt` (file names are shown, values are not). Enable once per clone:
  `git config core.hooksPath .githooks`
- **CI backstop:** the "Secret scan" job runs the same check when the repository secret
  `PRIVATE_PATTERNS` is set (GitHub → Settings → Secrets and variables → Actions → New repository
  secret; paste the lines of `private/patterns.txt`). Without the secret the step is skipped.
- Older commits still contain some real values; they were left as they are (owner's decision,
  2026-12-11). Once DNS, reverse DNS and email headers are live, these values are public anyway.
