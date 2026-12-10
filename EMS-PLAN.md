# EMS (Email Marketing System): Project Context and Phase-by-Phase Plan

Last updated: 2026-11-16
Owner / sole developer: Jay-R
Status: Research done, infrastructure partly known, domains not yet bought, build can start locally.

**Update 2026-12-10 (production topology, ADR-0008):** server .40 is not used and no extra VPS is bought. The app runs on **82.192.91.39** together with the only KumoMTA; every server .30–.39 runs KumoProxy, so mail leaves from each pair's own IP. Pair 10 (.39) is kept in reserve; 9 pairs × 35,000/day (final warmup stage) cover 300k. App domain: `extremetop.site`. DNS: Cloudflare. Plan: `.claude/tickets/2026-12-10-ems-production-setup.md` (local only).

**Update 2026-11-16 (later):** 1 server and 1 domain are reserved as the **deployment area** (app host: web app, API, PostgreSQL, Redis, Nginx). That leaves **10 servers and 10 domains for sending**, so the per-pair target at full volume is 30,000/day (300,000 / 10). The app server never sends marketing email.

---

## 0. How to use this document (instructions for the AI reading it)

You are helping one developer (Jay-R) build an internal bulk email system. Read sections 1 to 6 fully before writing any code.

Ground rules:
1. **Plan first, then code.** Work phase by phase (section 8). Finish and confirm each phase's acceptance criteria before the next one. Do not skip ahead.
2. **Local first.** Everything in phases 1 to 9 must work locally with Docker Compose and a fake inbox. Real sending only starts in phase 10, after the domains and Leaseweb access exist.
3. **Never invent facts.** Anything marked ASSUMPTION or OPEN QUESTION is not confirmed. Ask Jay-R, do not guess.
4. **Never hardcode secrets.** No passwords, API keys, SSH credentials or tokens in code, docker-compose.yml or this repo. Use `env_file: .env` and always provide `.env.example`.
5. **Never send real email to real recipients during development.** Dev and test sending goes only to the local fake inbox (Mailpit) or to Jay-R's own 2 test addresses.
6. **Respect the compliance rules in section 3.2.** One-click unsubscribe, authentication and complaint-rate limits are product requirements, not nice-to-haves.
7. Follow the code standards in section 7.
8. Keep answers direct and concise. Explain only non-obvious decisions.

---

## 1. Project summary

- **What:** An internal Email Marketing System (EMS) that sends marketing emails in bulk, with a dashboard showing opens, clicks, bounces and unsubscribes.
- **Who it's for:** Two casino brands at Netovation (iGaming company, Malta HQ): **Stakes.com** and **X7 Casino**.
- **Purpose of the emails:** Marketing outreach to potential players. Send only. There is no need to handle replies.
- **Target volume:** 300,000 emails per day (stated by management). Jay-R's view: treat it as a maximum target and design so it can exceed it later. 300k/day will not be possible on day one (see warmup, section 3.4).
- **Users:** Internal tool, used by Jay-R and colleagues. Management will receive admin access when it's ready.
- **Hosting:** Self-hosted (management decision). Servers are already purchased and owned by the company, so there is freedom to install what we want, subject to the hosting provider's network rules.
- **Email authoring:** Existing internal tool **Mailcraft** (built and owned by Jay-R). Workflow: create the email in Mailcraft, paste the HTML into the EMS, send.
- **Team:** Jay-R is the only developer assigned.
- **First time:** Nobody on the team has built bulk email infrastructure before, so deliverability and reputation work is new.

### Metrics the dashboard must show (required by management)
- Opens
- Bounces
- Clicks
- Unsubscribes

Also needed internally: sent, delivered, deferred, spam complaints, per-domain and per-IP health, per-campaign breakdowns.

---

## 2. Known infrastructure and inputs

### 2.1 Servers and IPs (11 servers, 1 IP each)

Provider: **Leaseweb Netherlands B.V.** (Amsterdam, AS60781). The manager described it as a "bulletproof provider", but the RIPE record shows the /24 assigned directly to Leaseweb, a mainstream host with an abuse desk (abuse@nl.leaseweb.com). Expect their abuse policy to apply, so confirm in writing that email marketing is allowed (open question OQ-3).

Network: `82.192.91.0/24` (inetnum netname LEASEWEB, status ASSIGNED PA), route `82.192.64.0/19`.

| # | IP | PTR (reverse DNS) | Blocklist check (2026-11-16) |
|---|----|-------------------|------------------------------|
| 1 | 82.192.91.30 | NONE SET | clean |
| 2 | 82.192.91.31 | NONE SET | clean |
| 3 | 82.192.91.32 | NONE SET | clean |
| 4 | 82.192.91.33 | NONE SET | clean |
| 5 | 82.192.91.34 | NONE SET | clean |
| 6 | 82.192.91.35 | NONE SET | clean |
| 7 | 82.192.91.36 | NONE SET | clean |
| 8 | 82.192.91.37 | NONE SET | clean |
| 9 | 82.192.91.38 | NONE SET | clean |
| 10 | 82.192.91.39 | NONE SET | clean |
| 11 | 82.192.91.40 | NONE SET | clean |

Blocklists checked: zen.spamhaus.org, b.barracudacentral.org, bl.spamcop.net, psbl.surriel.com, dnsbl-1.uceprotect.net. All clean. "Clean" on a new IP with no history is expected and is not a guarantee of inbox delivery.

Important observations:
- All 11 IPs are **consecutive in one /24**. Mailbox providers and blocklists often score reputation at the /24 level for new IPs. Treat them as one network: one bad IP or bad neighbor can hurt all. Warm slowly and monitor the whole range.
- **No PTR records yet.** Gmail, Yahoo and Microsoft expect a valid PTR that matches a hostname. PTR is set in the Leaseweb customer portal and needs the domains first.
- **Outbound port 25 is OPEN on all 11 servers** (tested 2026-11-16 from each server: SMTP `220` greetings received from Gmail, Outlook.com and Yahoo MX hosts). This proves connectivity only. It does not prove Leaseweb's rules allow bulk marketing mail (see OQ-3).
- Server logins (user and password) were given to Jay-R. **They must NOT be stored in this repo, in chat, or in any file.** Keep them in a password manager. Move to SSH keys and change default passwords on first access.
- **Server specs (checked on .32 and .40, identical; .30, .31 and the rest show the same Ubuntu image and disk, so the servers appear to come from one template):** virtual servers (hostnames `VM-<uuid>`), Ubuntu 24.04.5 LTS (kernel 6.8), 4 CPU cores, about 5.9 GB RAM, 99 GB disk (93 GB free), disk reports as rotational (`ROTA 1`, which is unreliable on VMs, so benchmark real disk speed), Docker not installed, IPv4 plus an IPv6 address on each (send over IPv4 only; disable IPv6 outbound in the MTA until IPv6 is properly set up and warmed).
- **Access:** SSH as `root` with a password on port 22 (credentials held by Jay-R, never stored in the repo). Hardening is required (see phase 6): create a non-root admin user, switch to SSH keys, disable root password login, firewall, fail2ban.
- **Concerns for the app server (.40):** 4 cores and about 5.9 GB RAM are enough to start, but tight for the app plus PostgreSQL plus Redis at 300k/day. 99 GB of disk fills in a few months of raw events (estimate: 15 to 25 GB per month) unless retention and rollups are implemented. Ask whether a larger VM is possible for the app server.
- **One of the 11 servers is the deployment area (app host).** Proposed: `82.192.91.40` (the last IP, so sending pairs stay sequential .30 to .39). Which server is used is to be confirmed (OQ-9). Server specs matter more for this one, because it runs the app, PostgreSQL and Redis and ingests about 1M events/day (estimate).

### 2.2 Domains (not purchased yet)

Management intends to buy 11 domains, one per server. **One domain is reserved for the deployment area (app/dashboard), and 10 are sending domains.** The proposed list:

```
extremetop.site
fortuner.world
juke.fit
santafe.fit
santafe.ink
spresso.fit
spresso.life
spresso.site
starex.ink
starex.world
wigo.live
```

**Concerns raised (recommend discussing with management before purchase):**
1. **Cheap TLDs** (.site, .world, .fit, .ink, .life, .live) are heavily abused by spammers, so filters are suspicious of them. Casino content already gets extra scrutiny. `.com` or `.net` is the safer choice. (Judgment based on deliverability guidance, not a hard rule.)
2. **No link to the brands.** Names like fortuner, starex, santafe, wigo and juke mean nothing to someone expecting Stakes or X7. Unrecognized senders get more spam reports, and the complaint rate must stay under 0.3%.
3. **The same name on several endings** (spresso x3, santafe x2, starex x2) resembles domain rotation, a pattern filters treat as a spam signal.
4. **No history check yet.** Check each name for prior use and blocklist status (for example Spamhaus DBL) before buying.

**Recommended policy (to propose to management):**
- `.com` (or `.net`) domains, brand-recognizable for Stakes and X7, not sequentially numbered, no repeated names across endings.
- Do not use the main brand domains (stakes.com and the X7 domain) for this bulk outreach. Keep their reputation safe for player/transactional email.
- Buy all domains at the **same registrar**, under the **company account**, with 2FA, and give Jay-R full DNS admin access (ideally an API token). Ask which registrar Netovation already uses for its brand domains. Cloudflare is a good option for DNS because of its API (recommendation, not verified pricing).
- A second person at the company should also hold access, so Jay-R is not the single key holder.
- Buy as one batch. Activate only 3 or 4 first and add the rest as each proves healthy.

**Pairing model:** one sending domain per IP for the 10 sending servers. Each pair gets a hostname such as `mail1.<domain>`, with a forward A record to the IP and a PTR from the IP back to that hostname (forward-confirmed reverse DNS).

**Deployment domain (app host):** one domain, pointing at the app server, hosts the admin dashboard (for example `app.<domain>`). It is not a sending domain: no marketing mail is sent from it or from the app server. Which of the final domains is used for this is to be decided (it can be the cheapest or least brand-sensitive one, since only staff use it). Tracking and unsubscribe links should NOT all share this one domain (see D-12).

Provisional mapping (will change once the final domains are known):

| Pair | IP | Domain | Hostname |
|------|----|--------|----------|
| 1 | 82.192.91.30 | TBD | mail1.TBD |
| 2 | 82.192.91.31 | TBD | mail2.TBD |
| 3 | 82.192.91.32 | TBD | mail3.TBD |
| 4 | 82.192.91.33 | TBD | mail4.TBD |
| 5 | 82.192.91.34 | TBD | mail5.TBD |
| 6 | 82.192.91.35 | TBD | mail6.TBD |
| 7 | 82.192.91.36 | TBD | mail7.TBD |
| 8 | 82.192.91.37 | TBD | mail8.TBD |
| 9 | 82.192.91.38 | TBD | mail9.TBD |
| 10 | 82.192.91.39 | TBD | mail10.TBD |
| App | 82.192.91.40 | TBD (deployment domain) | app.TBD (dashboard only, no mail sent) |

Per-pair daily target at full volume: 300,000 / 10 sending pairs = 30,000 emails per day. This is higher per pair than the original 11-pair idea (about 27,300), so the warmup should be even more careful, and losing one pair (paused or listed) pushes the others above 30k.

### 2.3 Email list

- Exists as a database or records held by another team. Jay-R has no access yet and no sample.
- **Origin is unknown** (OQ-5): customers who signed up, purchased, or scraped? Is consent recorded? This is the single biggest risk to the whole project.
- Import method must support **CSV upload**.
- For development: generate fake data. For first real tests: Jay-R's own 2 test email addresses only.
- No sample CSV available yet. A proposed format is in section 10.

---

## 3. Research findings

### 3.1 Feasibility of 300k/day
- 300k/day is about 3.5 emails per second averaged over 24 hours, or about 20/second in a 4-hour send window. Any modern MTA handles this on one small server.
- The bottleneck is **reputation**, not throughput. A new IP sending 300k on day one gets throttled, junked or blocked.
- Published benchmarks (blog posts, so treat as "plenty of headroom", not exact): KumoMTA about 523k messages/hour on a 4-core 8 GB VPS versus Postfix about 45k/hour.
- A front-end campaign app can be the bottleneck even when the MTA is fast: one report showed Mautic sending about 800 to 900 emails/hour into KumoMTA because it sent one message at a time over SMTP. Our app must inject in bulk and in parallel, and be load-tested.

### 3.2 Mailbox provider rules (apply once sending 5,000+/day to a provider)

Gmail and Yahoo (enforced since 2024) and Microsoft Outlook.com/Hotmail/Live (enforced since May 5, 2025):
- Authenticate with **SPF and DKIM**, and publish **DMARC** (at least `p=none`) aligned with the From domain. Microsoft rejects non-compliant mail with `550 5.7.515`.
- **One-click unsubscribe** (RFC 8058: `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`) plus a visible unsubscribe link in the body. Honor opt-outs within 2 days (target: immediately).
- Keep the **spam complaint rate under 0.3%**, ideally under 0.1%. 0.3% means 3 complaints per 1,000 delivered.
- Valid **PTR / reverse DNS**, TLS for connections, RFC 5322-compliant messages.
- The "bulk sender" classification is per domain and permanent.
- Never send with a gmail.com or other free-mail From address.

### 3.3 Sending engine options

| Option | Notes | Fit |
|--------|-------|-----|
| **KumoMTA** | Open source (Apache 2.0), Rust, Lua policy config, PowerMTA-style engine, per-domain traffic shaping, IP pools. Postmark migrated to it. No UI or campaign layer. | **Recommended** for self-hosted high volume. |
| Postal | MIT, platform in a box (UI, API, IP pools, tracking, webhooks). More transactional than campaign-oriented. | Reasonable fallback or reference. |
| Postfix | Mature, but one comparison suggests it suits MVPs under 100k/day and needs heavy tuning at scale. | Not recommended. |
| Amazon SES | Managed, about $0.10 per 1,000 emails (about $900/month at 9M/month) plus dedicated IPs. Rejected because management wants self-hosting, but a possible fallback. | Fallback only. |
| Listmonk / Mautic / Sendy / Mailtrain | Campaign front ends. Mautic is heavy; Listmonk has no automation. | We are building our own app instead. |

Decision (see D-1): KumoMTA as the sending engine, custom Next.js application for everything else.
To verify in KumoMTA docs during phase 2: out-of-band bounce handling, feedback-loop (ARF) parsing, HTTP injection API, per-source (per-IP) egress configuration, log hooks/webhooks.

### 3.4 IP and domain warmup

- Gradual volume ramp is mandatory. Typical schedules double over 4 to 8 weeks. Daily growth of about 30% to 50% is commonly suggested; daily doubling is considered too fast.
- Start with the most engaged recipients. A cold list with no engagement history makes warmup harder.
- Keep a regular daily cadence. Inbox providers reward predictability.
- Starting-point ramp per IP/domain pair (ASSUMPTION, adjust on live metrics):

| Day | Max emails per pair per day |
|-----|-----------------------------|
| 1 | 200 |
| 2 | 400 |
| 3 | 800 |
| 4 | 1,500 |
| 5 | 2,500 |
| 6 | 4,000 |
| 7 | 6,000 |
| 8 to 10 | 8,000 to 12,000 |
| 11 to 14 | 14,000 to 18,000 |
| 15 to 21 | 20,000 to 25,000 |
| 22 to 28 | 27,000 |
| 29+ | 30,000 (full per-pair target with 10 sending pairs) |

Staged activation (ASSUMPTION):
- Stage A: pairs 1 to 4 start on day 1.
- Stage B: pairs 5 to 8 start once stage A shows healthy metrics (about week 2 to 3).
- Stage C: pairs 9 and 10 start next.
- Realistic time to reach full 300k/day: about 6 to 8 weeks, assuming a good list and clean metrics.

Advance to the next step only if: complaint rate under 0.1%, hard bounce rate under about 2% (common guidance), no large deferral spikes, no blocklist listings. Otherwise hold or step back.

### 3.5 Tracking accuracy
- **Opens are unreliable.** Apple Mail Privacy Protection, Gmail image caching and security scanners create artificial opens. Show opens as "directional", store a machine-open flag.
- **Clicks need bot filtering.** Security scanners click links seconds after delivery. Flag suspicious clicks (instant clicks, many links clicked at once, known scanner IP ranges/user agents).
- Bounces, complaints and unsubscribes are the most reliable signals.
- Use an HTTPS tracking domain aligned with the sending domain.

### 3.6 Port 25
Most cloud hosts block outbound port 25 by default. Leaseweb's policy for these servers is unknown. Must be tested on each server before any MTA work counts.

---

## 4. Key risks

| ID | Risk | Impact | Mitigation |
|----|------|--------|-----------|
| R-1 | List is cold, purchased or without consent | Complaint rate above 0.3%, blocked domains and IPs, Leaseweb suspension, brand/licence harm | Get list origin and consent records in writing before real sending; store consent source per contact; suppress aggressively |
| R-2 | Cheap or unrelated domains | Junk-foldering, rejections, higher complaints | Push for .com, brand-related names; check domain history |
| R-3 | All 11 IPs in one /24 | Shared reputation fate | Slow staged warmup; monitor range; request IPs in other ranges if possible |
| R-4 | No PTR set | Rejected by Gmail/Yahoo/Microsoft | Set PTR in Leaseweb portal after domains exist |
| R-5 | Port 25 blocked or AUP forbids bulk mail | Cannot send at all | Test early; get written confirmation from Leaseweb account owner |
| R-6 | Single developer | Missed incidents, bus factor | Alerts, one-page dashboard, runbooks, second person with access |
| R-7 | Front-end app too slow | Cannot reach 300k/day | Bulk parallel injection, load test at 300k |
| R-8 | Casino content filtering | Lower inbox placement | Clean content, text version, no spam trigger patterns, monitor placement with seed accounts |
| R-9 | Regulation (Malta/EU/other) | Legal exposure | Ask for compliance guidance; record consent; honor opt-outs; (not legal advice) |
| R-10 | One server hosts the app, database and Redis (single point of failure, also the only copy of the data) | Outage or data loss stops all sending and tracking | Off-server backups, restore test, monitoring and alerts, enough RAM/SSD; consider a standby later |

---

## 5. Open questions and blockers

| ID | Question | Owner | Blocks |
|----|----------|-------|--------|
| OQ-1 | Final domain list (see 2.2 concerns), registrar, who buys, ETA | Manager | Phase 10 |
| OQ-2 | Leaseweb customer portal access (needed for PTR) | Manager | Phase 10 |
| OQ-3 | Written confirmation that email marketing is allowed on these Leaseweb servers and outbound port 25 is open | Manager / account owner | Phase 8 and 10 |
| OQ-4 | ~~Server specs, OS, SSH access~~ RESOLVED 2026-11-16 (see 2.1). Remaining: can the app server (.40) get more RAM and disk? | Manager | Phase 8 |
| OQ-5 | Origin of the email list; is there consent (source, date)? | Manager / list owner | Phase 10 (must be answered before any real send) |
| OQ-6 | Sample of about 20 rows of the real list with headers | Manager / list owner | Phase 3 import mapping (can use fake data for now) |
| OQ-7 | Split of 300k/day between Stakes and X7; target date; send days | Manager | Phase 2 and 10 |
| OQ-8 | From names and addresses per brand; unsubscribe page branding | Manager | Phase 5 and 10 |
| OQ-9 | Confirm which server and which domain are the deployment area (proposed: 82.192.91.40), and its specs (CPU, RAM, SSD), since it runs app, PostgreSQL and Redis | Manager | Phase 8 |
| OQ-10 | Which registrar/DNS provider does Netovation already use? | Manager | Phase 10 |
| OQ-11 | Compliance requirements for casino marketing in target countries (self-exclusion lists, consent) | Manager / compliance | Phase 4 and 10 |
| OQ-12 | Who else gets admin access, and who is the backup person? | Manager | Phase 6 |

---

## 6. Decisions and assumptions

| ID | Decision / assumption | Status |
|----|----------------------|--------|
| D-1 | KumoMTA as MTA, custom Next.js app for campaigns, tracking, dashboard | Proposed |
| D-2 | One sending domain paired with one IP; hostname `mailN.<domain>`; PTR matches | Proposed |
| D-3 | Separate sending domains from the main brand domains | Proposed |
| D-4 | MTA node on each of the 10 sending servers (.30 to .39); the 11th server (proposed .40) is the deployment area hosting the app, PostgreSQL, Redis and Nginx | Agreed in principle (which server: OQ-9) |
| D-5 | Local-first build; real infra only in phase 10 | Agreed |
| D-6 | Mailcraft HTML pasted into the EMS; EMS adds tracking, unsubscribe and plain-text part | Agreed |
| D-7 | Global suppression list across both brands (an unsubscribe or hard bounce suppresses everywhere), per-brand preference optional later | Assumption |
| D-8 | Admin and Operator roles only in v1 | Assumption |
| D-9 | Contact data is deduplicated and lowercased on import; email verification step before sending | Proposed |
| D-10 | Opens are displayed as directional, clicks bot-filtered | Proposed |
| D-11 | 10 sending pairs plus 1 deployment server/domain; full-volume target is 30,000/day per sending pair | Agreed in principle |
| D-12 | Tracking and unsubscribe links use a subdomain of each sending domain (for example `track.<sendingdomain>`) pointing at the app server, instead of one shared domain. A single shared link domain would let one bad reputation affect every campaign. The deployment domain serves only the admin dashboard | Proposed |

---

## 7. Stack and code standards

- Next.js 15 (App Router), React 19, TypeScript 5.x **strict mode, no `any`**
- Tailwind CSS 4.x, shadcn/ui
- TanStack Query v5 (server state), Zustand v5 (client state)
- PostgreSQL 16, Prisma 6.x
- Auth.js v5
- Redis 7.x via ioredis (job queues with BullMQ; rate limiting; caching)
- Zod v3 for validation of every input (API bodies, CSV rows, env vars)
- GSAP 3.x only if animation is needed: use `useGSAP()` from `@gsap/react` inside `"use client"` components, never raw `useEffect`, register plugins at file level
- Docker 27.x, Docker Compose v2, Nginx, GitHub Actions, Node.js 22 LTS
- Latest stable versions only
- Security first; DRY; mobile-first responsive UI; proper error handling on **all** API routes; environment variables for all secrets; always provide `.env.example`; `env_file: .env` in Compose, never inline secrets

---

## 8. Phase-by-phase plan

Legend: **[LOCAL]** can be done now with no domains and no server access. **[NEEDS INFRA]** needs servers and/or domains.

### Phase 1: Discovery [LOCAL, mostly done]
Goal: Lock scope, requirements and the list of unknowns.
Tasks:
- Confirm the requirements in section 1 with management.
- Send the manager the question list (section 5) and track answers.
- Decide naming for the project and repository.
- Confirm domain policy (section 2.2).
Deliverables: signed-off requirements, answered OQ list (or documented assumptions).
Acceptance: every OQ has an owner and either an answer or a documented assumption.

### Phase 2: Architecture [LOCAL]
Goal: Decide how the pieces fit before writing code.
Tasks:
- Finalize the topology:
  ```
  Admin/operator (browser)
        |
  Next.js app (UI + API) --- PostgreSQL (data, events)
        |                         |
      Redis (BullMQ queues) ------+
        |
  Injector workers (batch, parallel)
        |
  KumoMTA node per IP/domain pair (10 sending servers, 82.192.91.30..39)
        |                           ^
     Internet (recipients)          | bounce / FBL / delivery logs via webhook
  Tracking endpoints (open pixel, click redirect, unsubscribe) on HTTPS tracking domain(s)
  ```
- Define the dispatch rule: how a campaign's recipients are split across active IP/domain pairs, honoring each pair's warmup cap and the brand's From domain.
- Verify the KumoMTA items listed in 3.3 against its docs; write a short ADR for each decision.
- Plan event ingestion volume: 300k sends/day can produce around 1M events/day (delivery, opens, clicks, bounces), so plan monthly partitioning and rollups (estimate).
- Plan bounce handling: dedicated bounce/return-path domain with MX to the MTA, VERP or equivalent.
- Define environments: local (Compose), production (10 MTA nodes plus 1 app host on the deployment server and domain).
Deliverables: architecture doc with diagram, ADRs, list of KumoMTA capabilities verified.
Acceptance: every requirement maps to a component; no unknown remains for the local build.

### Phase 3: Database [LOCAL]
Goal: A schema that handles hundreds of millions of events per year.
Entities (Prisma models):
- `User` (Auth.js, role ADMIN or OPERATOR), `AuditLog`
- `Brand` (Stakes, X7), `SendingDomain`, `SendingIp`, `SendingPair` (domain + IP + hostname + status)
- `WarmupPlan` / `WarmupStage` (per pair: day, daily cap, status)
- `Contact` (email unique and lowercased, status, source, consentSource, consentAt, brand tags, createdAt), `ContactList`, `ListMembership`
- `ImportJob` and `ImportRowError`
- `Template` (html, text, brand, source = mailcraft)
- `Campaign` (brand, template, list, status, schedule, send window, throttle), `CampaignRecipient`/`Message` (contact, pair used, message-id, status, timestamps)
- `Event` (type: delivered, deferred, bounce_hard, bounce_soft, complaint, open, click, unsubscribe; machine/bot flag; timestamp; metadata). Partition by month.
- `Suppression` (email, reason, source, createdAt): global and checked before every send
- `DomainHealthSnapshot` (daily per pair: sent, delivered, bounce, complaint rates)
Tasks:
- Write Prisma schema, migrations, indexes (email, campaign, event time, message-id).
- Seed script for fake data up to 300k contacts.
- Retention and rollup strategy for events. This is required, not optional: the app server has only 99 GB of disk, and raw events plus message records may grow 15 to 25 GB per month (estimate). Keep raw events for about 30 to 60 days, roll up older data into daily aggregates, and archive or delete the rest. Back up off-server.
Acceptance: seed of 300k contacts and 1M events loads, and dashboard queries return in acceptable time (target under 1s for campaign summary).

### Phase 4: API [LOCAL]
Goal: Secure, validated, documented API with consistent error handling.
Route groups (`/api/v1`):
- Auth (Auth.js), user and role management (admin only)
- Contacts and lists: **streaming CSV import** (see section 10), validate with Zod, normalize, dedupe, check suppression, store source and consent fields, report row errors, import progress endpoint
- Templates: create from pasted Mailcraft HTML, preview, plain-text generation
- Campaigns: create, schedule, pause, resume, cancel; dispatch logic and per-pair caps
- Tracking (public): open pixel, click redirect (signed tokens), unsubscribe page plus **one-click POST endpoint** (RFC 8058)
- Webhooks from the MTA (signed): delivery, bounce, deferral, complaint events
- Stats: campaign, brand, domain and IP health
- Domains/IPs: manage pairs, warmup state, pause a pair
Rules:
- Zod validation on every input; consistent error shape; no unhandled promise rejections
- Rate limiting (Redis), request logging, idempotent webhook handling
- Signed, expiring tokens for tracking and unsubscribe links (no guessable IDs)
Acceptance: all endpoints covered by tests; invalid input never returns a 500.

### Phase 5: Frontend [LOCAL]
Goal: Working UI for the operator and admin.
Screens:
- Login and role-aware navigation
- Contact import (drag and drop CSV, column mapping, progress, error report)
- Lists and contacts, suppression list view
- Template editor: paste HTML, preview desktop and mobile, auto-generated plain text, test-send to own inbox
- Campaign builder: brand, From, subject, list, template, schedule, throttle, review step
- Dashboard: opens (labelled directional), clicks (bot-filtered), bounces, unsubscribes, complaints, per-campaign and per-brand, per-domain/IP health with warmup progress
- Admin: users, sending pairs, warmup controls, audit log
Notes: TanStack Query for server state, Zustand for UI state, shadcn/ui, mobile-first.
Acceptance: full flow works locally from CSV import to campaign to dashboard numbers.

### Phase 6: Security [LOCAL]
Goal: Protect the system, recipients and the sending reputation.
Tasks:
- Auth.js v5 with strong session settings; role-based access control (Admin and Operator); 2FA for admins if feasible
- Secrets only via environment variables; `.env.example` maintained; secret scanning in CI
- Input validation everywhere (Zod); output escaping; CSV injection protection on exports
- HTTPS everywhere; secure cookies; CSRF protection; security headers; rate limits on public endpoints
- Signed webhook verification; token expiry on tracking and unsubscribe links
- Abuse protection for the product itself: daily send caps, kill switch, approval step for large campaigns, audit log of who sent what
- SSH hardening on all servers: keys only, change default passwords, firewall (open only what is needed), fail2ban
- Admin dashboard on the deployment domain: restrict by IP allowlist or VPN where possible; the app server must not send marketing mail; only the tracking and unsubscribe paths are public
- Principle of least privilege for the MTA nodes and database
Acceptance: security checklist passed; no secrets in the repo; kill switch tested.

### Phase 7: UI/UX [LOCAL]
Goal: Make the tool safe and fast to use for a non-expert.
Tasks:
- Clear warnings: complaint rate rising, bounce spikes, pair paused, warmup cap reached
- Pre-send checklist screen (authentication OK, unsubscribe present, list verified, suppression applied, sending cap)
- Plain explanations for metrics, with the directional label on opens
- Responsive layouts, accessible components, empty and error states
- Optional restrained GSAP animation using the `useGSAP()` pattern
Acceptance: a new operator can complete import, test-send and campaign creation without help.

### Phase 8: DevOps [LOCAL, then NEEDS INFRA]
Goal: Reproducible environments and safe deployment.
Local:
- Docker Compose v2 stack: app, PostgreSQL 16, Redis 7, **Mailpit** (fake inbox), **KumoMTA** (outbound, delivering into Mailpit), a mock receiver that returns configurable bounces and deferrals
- `.env.example`, `env_file: .env`, no inline secrets
- Seed and load-test scripts
Production (needs infra):
- Check each server: run `check-ips.sh server` (specs, OS, outbound port 25 to Gmail, Outlook and Yahoo)
- Install and configure KumoMTA on each of the 10 sending servers from a template; each node binds its own IP and signs with its own domain's DKIM key
- Deploy app, PostgreSQL, Redis on the deployment server (proposed 82.192.91.40, OQ-9) behind Nginx with TLS on the deployment domain; backups of PostgreSQL stored **off the server** (it is a single point of failure); log rotation; firewall allowing only 80/443 and SSH
- GitHub Actions: lint, type-check, test, build, deploy; secrets in GitHub encrypted secrets, not in the repo
- Monitoring and alerts: queue depth, send rate, bounce and complaint rates, disk, CPU, MTA health, blocklist status
- DNS automation script (once domains exist): creates all records for all domains from one list via the DNS provider API
Acceptance: `docker compose up` gives a working local stack; production nodes pass the port 25 test.

### Phase 9: Testing [LOCAL]
Goal: Prove it works before any real send.
Tasks:
- Unit tests (validation, CSV parsing, dedupe, token signing, dispatch and cap logic)
- Integration tests (import to campaign to MTA to Mailpit to events to dashboard)
- Simulated failure tests: hard and soft bounces, complaints, deferrals, MTA down, Redis down, duplicate webhooks
- Unsubscribe tests: one-click POST works without login, suppression applied immediately, never mailed again
- Header tests: SPF/DKIM/DMARC structure, `List-Unsubscribe` and `List-Unsubscribe-Post`, plain-text part, tracking rewrites
- **Load test:** 300k fake contacts, full campaign dispatch against the mock receiver; measure end-to-end time and DB load; target is sustained throughput well above 300k in a 4-hour window
- Security tests (auth, role checks, rate limits)
Acceptance: all tests green; load test hits the target with headroom.

### Phase 10: Launch and warmup [NEEDS INFRA]
Prerequisites (all must be true): domains bought and DNS access granted (OQ-1, OQ-10), Leaseweb portal access (OQ-2), written confirmation for bulk email and port 25 (OQ-3), list origin and consent answered (OQ-5), servers accessible (OQ-4).

Steps:
1. Run the DNS automation script. Per domain:
   - `mailN.<domain>` A record to its IP
   - **SPF:** `v=spf1 ip4:<IP> -all` (or `~all` while testing)
   - **DKIM:** one key per domain, selector published as TXT
   - **DMARC:** start `v=DMARC1; p=none; rua=mailto:<reports mailbox>`, tighten to quarantine later
   - Return-path/bounce domain with MX to the MTA
   - Tracking subdomain (HTTPS) pointing to the app
2. Set PTR for each IP in the Leaseweb portal to `mailN.<domain>`; verify forward and reverse match.
3. Register each domain in Google Postmaster Tools; register the IP range in Microsoft SNDS/JMRP; set up a DMARC report mailbox.
4. Test sends: first to Jay-R's 2 real test emails, then a seed list of 10 to 20 accounts across Gmail, Outlook and Yahoo; run a mail-tester score; read the raw headers for SPF, DKIM and DMARC = pass.
5. Run the list through an email verification service; load it with consent and source recorded; apply suppression.
6. Start warmup, Stage A (pairs 1 to 4) at the day-1 caps in 3.4. Daily review of: complaint rate, hard bounce rate, deferrals, Postmaster reputation, blocklist checks.
7. Advance only if the gates in 3.4 are met; add Stage B and C pairs on schedule.
8. Document runbooks: pause a pair, handle a blocklist listing, handle a complaint spike, rotate DKIM keys.
9. Handover: give management the admin access setup; confirm a second person has access.
Acceptance: Stage A running for a week with complaint rate under 0.1% and no blocklist listings; full volume reached by about week 6 to 8 or deliberately held.

---

## 9. Local development environment (Docker Compose)

Services:
- `app`: Next.js 15 (Node 22)
- `postgres`: PostgreSQL 16
- `redis`: Redis 7
- `mailpit`: fake inbox and SMTP sink (web UI to inspect messages and headers)
- `kumomta`: outbound MTA delivering into Mailpit or the mock receiver
- `mock-receiver`: SMTP receiver that can return hard bounce, soft bounce, deferral or accept, based on the recipient address pattern (for example `bounce-hard@`, `defer@`, `ok@`)

To test clicks and unsubscribes from a phone or from real test inboxes, use a temporary tunnel (Cloudflare Tunnel or ngrok). Never use production data locally.

---

## 10. CSV import specification (proposed)

Header row required. Encoding UTF-8. Streaming parse, no full-file load into memory. Dedupe case-insensitively. Reject invalid syntax, role accounts (`admin@`, `info@`) optional.

| Column | Required | Notes |
|--------|----------|-------|
| email | yes | lowercased, trimmed, validated |
| first_name | no | personalization |
| last_name | no | personalization |
| country | no | for segmentation and compliance |
| brand | no | `stakes` or `x7`; may also be chosen at import time |
| source | strongly recommended | where the contact came from |
| consent_date | strongly recommended | ISO date |
| consent_source | strongly recommended | for example signup form, promo opt-in |

Import report: total rows, imported, duplicates, invalid, suppressed, errors CSV for download.
The real column layout is unknown (OQ-6). The importer should support column mapping.

Sample fake data for development:
```
email,first_name,last_name,country,brand,source,consent_date,consent_source
alice@example.com,Alice,Test,MT,stakes,seed,2026-01-01,seed-data
bob@example.com,Bob,Test,PH,x7,seed,2026-01-01,seed-data
```

---

## 11. Email message requirements

Every message must have:
- Authenticated From on the paired sending domain (SPF, DKIM, DMARC aligned)
- `List-Unsubscribe: <https://.../u/TOKEN>, <mailto:...>`
- `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
- Visible unsubscribe link in the body and the sender's postal/business identity (check the legal requirement with management)
- HTML plus auto-generated plain-text alternative
- Click links rewritten through the HTTPS tracking domain with signed tokens; open pixel appended; both optional per campaign
- Unique `Message-ID`, correct `Date`, RFC 5322 compliance
- A real, monitored reply-to or From mailbox. Replies are not handled by the EMS, but the address must exist and bounces/complaint reports need a receiving mailbox.

Mailcraft HTML intake: accept pasted HTML, inline CSS if needed, validate size (keep under about 100 KB for Gmail clipping), block scripts, sanitize.

---

## 12. Scripts

`check-ips.sh` (already created, Jay-R has it, plus `ips.txt` with the 11 IPs):
- `./check-ips.sh remote ips.txt` on a PC with `dig` (WSL Ubuntu on Windows works): PTR, ASN/owner, 5 blocklists per IP. Use the ISP DNS resolver (not 8.8.8.8 or 1.1.1.1) or Spamhaus refuses queries.
- `./check-ips.sh server` on each server: hostname, public IP, OS, CPU, RAM, disk, and outbound port 25 banner test to Gmail, Outlook and Yahoo MX hosts.

Still to write: domain check (Spamhaus DBL lookup and registration history) once domains are chosen; DNS automation script; seed and load-test scripts.

---

## 13. Environment variables (starting point for `.env.example`)

```
# App
NODE_ENV=development
APP_URL=http://localhost:3000
TRACKING_BASE_URL=http://localhost:3000
AUTH_SECRET=
AUTH_URL=http://localhost:3000

# Database / cache
DATABASE_URL=postgresql://USER:PASSWORD@postgres:5432/ems
REDIS_URL=redis://redis:6379

# MTA
MTA_INJECT_URL=http://kumomta:8000
MTA_WEBHOOK_SECRET=
TOKEN_SIGNING_SECRET=

# DNS automation (phase 10)
DNS_PROVIDER_API_TOKEN=

# Limits
GLOBAL_DAILY_SEND_CAP=300000
```
No real values in the repo. Server SSH credentials never go in env files in the repo.

---

## 14. Monitoring thresholds (starting values)

| Signal | Target | Action |
|--------|--------|--------|
| Spam complaint rate | under 0.1% (hard limit 0.3%) | pause the pair above 0.2% |
| Hard bounce rate | under about 2% | pause and clean the list |
| Deferral spike | investigate | slow the pair |
| Blocklist listing | none | pause the pair and investigate |
| Gmail Postmaster reputation | High/Medium | slow or pause if dropping |
| Unsubscribe rate | track | review content and targeting |
| Queue depth | stays bounded | scale injectors or investigate |

---

## 15. Sources used in the research

- KumoMTA vs Postfix vs Exim: https://dev.to/dhiraj_chatpar_e54b46b388/open-source-mta-showdown-kumomta-vs-postfix-vs-35nl
- Postmark migrated to KumoMTA: https://postmarkapp.com/blog/we-migrated-our-email-infrastructure-to-kumomta-heres-why-it-matters-for-you
- Postal overview: https://openapps.pro/apps/postal
- Mautic slow sending report: https://forum.mautic.org/t/mautic-5-slow-email-sending-25k-contacts-via-custom-smtp-taking-too-long/37360
- Gmail/Yahoo requirements: https://documentation.onesignal.com/docs/en/new-google-and-yahoo-email-updates.md and https://www.courier.com/blog/email-sender-requirements
- Microsoft Outlook requirements: https://intodns.ai/citations/microsoft-outlook-sender-requirements
- IP warming: https://www.braze.com/resources/articles/ip-warming-practical-guide
- Port 25 blocking: https://www.captaindns.com/en/blog/port-25-blocked-diagnosis-solutions
- Amazon SES pricing: https://dev.to/mr_manushukla/amazon-ses-pricing-plans-in-2026-essentials-vs-pro-vs-enterprise-and-when-a-la-carte-still-wins-1ohg
- Tracking distortion: https://www.bigmailer.io/blog/about-bots-and-email-tracking/
- RIPE registry data for 82.192.64.0 - 82.192.95.255 (Leaseweb): https://nerd.cesnet.cz/nerd/ipblock/82.192.64.0%20-%2082.192.95.255

---

## 16. Where we are right now (checklist)

- [x] Feasibility and approach researched
- [x] 11 IPs identified, owner confirmed (Leaseweb), 5 blocklists clean
- [x] Local check script written and run
- [x] Domains decided and bought (all 11, 2026-12-08)
- [ ] Leaseweb portal access
- [x] Server SSH access (root, password) and port 25 test: all 11 servers can reach Gmail, Outlook and Yahoo on port 25
- [ ] SSH hardening on all servers (non-root user, keys, firewall, fail2ban)
- [ ] Written confirmation that bulk email is allowed
- [ ] List origin and consent confirmed
- [ ] Sample CSV (not available yet, using fake data)
- [x] Phases 2 to 9 built locally (2026-12-09): app, worker, KumoMTA, UI, security hardening, CI, integration/load tests, runbooks. See `README.md` and `.claude/tickets/2026-12-02-ems-local-build.md`
- [x] App host decided (2026-12-10): .39 runs the app + central KumoMTA, KumoProxy on .30–.39, pair 10 in reserve (ADR-0008)
- [x] Production setup built (2026-12-10): pair registry, DNS generator + Cloudflare sync, KumoMTA via KumoProxy, pair health + alerts, production stack, auto-deploy with rollback, server setup scripts, Claude prompts, go-live check (`docs/runbooks/prod-claude-prompts.md`)
- [ ] Servers set up, DNS, PTR (Leaseweb portal), go-live + warmup

**Next action:** set up the servers with `docs/runbooks/prod-claude-prompts.md` (P0–P4), then `docs/runbooks/go-live.md`. Open business items (written bulk-mail permission, list consent, a real sample CSV, brand Reply-To/postal address) block real sending, not the setup.
