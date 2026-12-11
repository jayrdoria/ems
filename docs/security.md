# EMS security checklist

Phase 13 of the local build. Each item names where it is enforced and how it is verified.
Re-run this list before every production deploy, together with `pnpm check:deploy`.

## Authentication and sessions

| #   | Control                                                                                                                                                                                        | Where                                                           | Verified by                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------- |
| A1  | Google Workspace SSO: `hd` **and** email domain checked server-side, `email_verified` required, sign-in only for invited users                                                                 | `src/auth.ts`, `src/server/auth/policy.ts`                      | `policy.test.ts`                                  |
| A2  | Password login only behind `PASSWORD_LOGIN_ENABLED` (forced on while Google is not configured, as an anti-lockout); argon2 hashes; failed-attempt rate limit per IP and per email              | `src/auth.ts`, `src/server/auth/password.ts`                    | `password.test.ts`, `rate-limit.int.test.ts`      |
| A3  | Password login on in production: logged 3× at boot (`SECURITY: password login is enabled in production`) and **fails the deploy check** unless `--allow-password-login` is passed deliberately | `src/instrumentation.ts`, `src/server/security/deploy-check.ts` | `security.test.ts`                                |
| A4  | JWT session max-age 8 h; user, role and `isActive` re-read from the DB on every request (disabling a user takes effect on their next click)                                                    | `src/auth.config.ts`, `src/server/auth/session.ts`              | `users.int.test.ts`                               |
| A5  | Secure, `__Secure-` prefixed, HttpOnly, SameSite=Lax session cookies over https and always in production                                                                                       | `src/auth.config.ts` (`useSecureCookies`)                       | Manual: DevTools → Cookies on the production host |
| A6  | MFA: enforced by Google Workspace (EMS-PLAN D2/D7)                                                                                                                                             | Google admin console                                            | Workspace policy                                  |

## Authorization

| #   | Control                                                                                                                                     | Where                                   | Verified by                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------- |
| Z1  | Every `/api/v1` handler wrapped in `apiRoute` (auth, role, rate limit, Zod)                                                                 | `src/server/api/handler.ts`             | `route-guard.test.ts` fails on an unwrapped handler |
| Z2  | Admin-only APIs: users, settings, kill switch (write), pairs (write), audit log, warmup plans, suppression removal, campaign approve/reject | route `access: "admin"`                 | `handler.test.ts`, `users.int.test.ts`              |
| Z3  | Admin screens return 404 to operators (server layout), on top of Z2                                                                         | `src/app/(dashboard)/admin/layout.tsx`  | `tests/e2e/happy-path.spec.ts`                      |
| Z4  | Middleware redirects to `/login` without a session on all pages except `/login` and `/u/*`                                                  | `src/middleware.ts`, `src/lib/paths.ts` | `paths.test.ts`                                     |

## Request hardening

| #   | Control                                                                                                                                                                                                                    | Where                                                         | Verified by                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------- |
| R1  | CSRF: signed-in API mutations refused when `Sec-Fetch-Site: cross-site` or `Origin` is not `APP_URL`/`AUTH_URL` (403). Server actions and Auth.js use their own Origin / CSRF-token checks. Session cookie is SameSite=Lax | `src/server/security/csrf.ts`                                 | `security.test.ts`, `handler.test.ts`                     |
| R2  | Zod validation of every body, query, param, CSV row, env var and webhook; invalid input → 400, never 500                                                                                                                   | `apiRoute`, services                                          | `handler.test.ts`                                         |
| R3  | Rate limits (Redis): API per user, login, uploads, test sends, public tracking/unsubscribe/webhook per IP                                                                                                                  | `src/lib/rate-limit.ts`                                       | `rate-limit.int.test.ts`                                  |
| R4  | Body size capped while reading; uploads checked against `Content-Length`                                                                                                                                                   | `src/server/api/request.ts`, `src/server/import/storage.ts`   | `request.test.ts`, `import.int.test.ts`                   |
| R5  | Optional dashboard IP allowlist (`DASHBOARD_IP_ALLOWLIST`, IPs/CIDRs): pages and signed-in API return 404 to other IPs; tracking, unsubscribe and the MTA webhook stay open. Needs Nginx to set `X-Real-IP`                | `src/server/security/ip-allowlist.ts`, middleware, `apiRoute` | `security.test.ts`                                        |
| R6  | MTA webhook HMAC-signed and idempotent; tracking/unsubscribe tokens HMAC-signed with rotation; click redirects only to stored campaign links (no open redirect)                                                            | `src/server/mta/webhook.ts`, `src/server/mail/tokens.ts`      | `webhook.test.ts`, `tokens.test.ts`, `events.int.test.ts` |

## Response headers

| #   | Header                            | Value                                                                                                                                                                                                                                                                               |
| --- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | `Content-Security-Policy` (pages) | Per-request nonce + `'strict-dynamic'`; `object-src 'none'`; `frame-ancestors 'none'`; `base-uri 'self'`; `form-action 'self' https://accounts.google.com`; `upgrade-insecure-requests` in production; `'unsafe-eval'` and `ws:` only in development (`src/server/security/csp.ts`) |
| H2  | `Content-Security-Policy` (API)   | `default-src 'none'; frame-ancestors 'none'`                                                                                                                                                                                                                                        |
| H3  | `X-Frame-Options`                 | `DENY`                                                                                                                                                                                                                                                                              |
| H4  | `X-Content-Type-Options`          | `nosniff`                                                                                                                                                                                                                                                                           |
| H5  | `Referrer-Policy`                 | `strict-origin-when-cross-origin`                                                                                                                                                                                                                                                   |
| H6  | `Permissions-Policy`              | camera, microphone, geolocation, payment, usb off                                                                                                                                                                                                                                   |
| H7  | `Cross-Origin-Opener-Policy`      | `same-origin`                                                                                                                                                                                                                                                                       |
| H8  | `Strict-Transport-Security`       | `max-age=63072000; includeSubDomains`, production only                                                                                                                                                                                                                              |
| H9  | `X-Powered-By`                    | removed                                                                                                                                                                                                                                                                             |

Verify: `curl -sI https://<app-host>/login` and `curl -sI https://<app-host>/api/v1/me`.

## Content

| #   | Control                                                                                                                                                                                                                             | Where                                            | Verified by          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------- |
| C1  | Template HTML sanitized (scripts, event handlers, script/data URLs, frames, forms, svg, meta refresh, CSS expressions)                                                                                                              | `src/server/mail/sanitize.ts`                    | `sanitize.test.ts`   |
| C2  | Template preview rendered in an iframe with an empty `sandbox` (no scripts, opaque origin), and it inherits the page CSP                                                                                                            | `template-editor.tsx`                            | e2e happy path       |
| C3  | CSV exports are formula-safe: cells starting with `= + - @`, tab or CR are prefixed with `'`. **Audit (2026-12-09):** the only CSV export is the import error report (`/api/v1/imports/{id}/errors`), and it goes through `csvLine` | `src/lib/csv.ts`, `src/server/import/service.ts` | `csv.test.ts`        |
| C4  | Upload file names never used as paths (server-generated storage path)                                                                                                                                                               | `src/server/import/storage.ts`                   | `import.int.test.ts` |

## Secrets and supply chain

| #   | Control                                                                                                                             | Where                      | Verified by                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------- |
| S1  | Secrets only in `.env` (gitignored), `env_file: .env` in Compose, `.env.example` with empty values                                  | repo root                  | `git check-ignore .env`                       |
| S2  | Env validated at boot; error messages name keys, never values                                                                       | `src/lib/env.ts`           | `env.test.ts`                                 |
| S3  | gitleaks on the full history in CI; locally: `docker run --rm -v "$PWD:/repo" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact` | `.github/workflows/ci.yml` | 2026-12-09: no leaks (history + working tree) |
| S4  | CI: lint, typecheck, format, unit tests, build, integration tests (Postgres + Redis services, per-run random secrets), gitleaks     | `.github/workflows/ci.yml` | CI run inside every Deploy                    |
| S5  | pnpm blocks dependency install scripts except an allow-list (Prisma, esbuild); lockfile frozen in CI                                | `package.json`             | CI                                            |

## Before each production deploy

1. Load the production environment and run `pnpm check:deploy`. It must pass. It fails when:
   NODE_ENV is not production; `APP_URL`, `AUTH_URL` or `TRACKING_BASE_URL` is not https;
   `KUMO_SMARTHOST` is set; Google SSO is not configured; password login is on (unless
   `--allow-password-login` is passed); or `DASHBOARD_IP_ALLOWLIST` is malformed.
2. Check the headers (H1–H8) with `curl -sI`.
3. Sign in once and confirm the session cookie is `__Secure-authjs.session-token`, `Secure`, `HttpOnly`.

## Production infrastructure (ADR-0008, ADR-0009)

| #   | Control                                                                                                                                                                     | Where                                                    | Verified by                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------- |
| P1  | SSH keys only on every server, no root login, fail2ban; lockdown refused until the admin has a key and a password                                                           | `deploy/bootstrap/lib.sh` (`ssh_lockdown`)               | `sshd -T` in prompt P1/P4 verification            |
| P2  | Firewall: app server 22/80/443/25 (+5000 from Docker networks); sending servers 22 + 5000 from the app server only. Only Nginx (80/443) and KumoMTA (25) are published      | `app-server.sh`, `sending-server.sh`, `compose.prod.yml` | `ufw status verbose`                              |
| P3  | KumoProxy requires SOCKS5 username/password (RFC 1929) on top of the firewall                                                                                               | `infra/kumo-proxy/proxy.lua`                             | proxy logs refuse a wrong password                |
| P4  | KumoMTA strict mode: no pair without a proxy, no unknown tenant, no From domain without DKIM                                                                                | `infra/kumomta/policy/init.lua`                          | `kumod --validate`, refused injections (ADR-0008) |
| P5  | KumoMTA HTTP API (inject, admin) only on the internal Docker network                                                                                                        | `compose.prod.yml`, `check:deploy`                       | `check:deploy` (MTA_INJECT_URL internal)          |
| P6  | Tracking hosts serve only tracking, unsubscribe and page assets; unknown host names dropped                                                                                 | `src/server/nginx/config.ts`                             | `config.test.ts`; curl in prompt P3               |
| P7  | Deploy key: forced command, one 40-char SHA or `rollback`, sudo for that command only; registry token only for the job, via stdin                                           | `deploy/bin/ems-deploy-ssh`, `/etc/sudoers.d/ems-deploy` | sandbox test (ADR-0009)                           |
| P8  | Secrets: `/opt/ems/.env` 0600 root, generated without being printed; the proxy password is typed by the owner; `check:deploy` refuses missing, short or placeholder secrets | `app-server.sh --generate-secrets`, `deploy-check.ts`    | `security.test.ts`, `env-examples.test.ts`        |
| P9  | DKIM private keys never leave the app server (0600, KumoMTA's user)                                                                                                         | `pnpm dkim:generate`                                     | `prod-setup.int.test.ts`                          |
| P10 | Database dump before every migration; off-server backup still to do before the first campaign (D5)                                                                          | `ems-deploy`                                             | `/opt/ems/backups`                                |
