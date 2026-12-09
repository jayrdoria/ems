# Runbook: pause and resume a sending pair

A **pair** is one sending IP + one sending domain (KumoMTA tenant `pair-<n>`). Pausing it stops
EMS from giving it new messages **and** suspends delivery of mail already queued in KumoMTA for
that pair. Other pairs keep sending; campaigns automatically use the remaining pairs within their
warmup caps.

## When

- A pair was **auto-paused** (Dashboard → Warnings: "Pair N is paused: auto: complaint rate …").
  EMS does this by itself when, after at least 200 attempts that day, complaints exceed 0.2% or
  hard bounces exceed 2% (EMS-PLAN §14).
- The pair's IP or domain is on a blocklist (see `blocklist-hit.md`).
- Gmail Postmaster shows the domain's reputation dropping to "Low" or "Bad".
- You are changing DNS (DKIM rotation, PTR fix) and want no mail out meanwhile.

## Pause

1. Admin → **Pairs & warmup** → `⋯` on the pair → **Pause**.
2. Enter a reason (it goes to the audit log), confirm.
3. Check: the pair shows **Paused**; Dashboard → Warnings lists it.

Nothing is lost: messages planned for this pair stay queued and are re-dispatched to other pairs
or to this one after it resumes. Mail already inside KumoMTA waits (suspension lasts up to 30
days).

## Investigate before resuming

| Look at                           | Where                                                     | Healthy                              |
| --------------------------------- | --------------------------------------------------------- | ------------------------------------ |
| Today's complaints / hard bounces | Dashboard → pairs table (live)                            | complaints < 0.1%, hard bounces < 2% |
| Last health check decision        | Pairs & warmup → "Last health check"                      | ADVANCE or HOLD                      |
| Which campaign caused it          | Campaigns → recent ones on this pair's brand → stat tiles | —                                    |
| Blocklists                        | `blocklist-hit.md` step 1                                 | not listed                           |
| Gmail Postmaster Tools            | postmaster.google.com, the pair's domain                  | reputation Medium or High            |

Typical causes: a list with old or bought addresses (many hard bounces), a campaign sent to people
who did not expect it (complaints), a sudden volume jump.

Fix the cause first: remove the bad list from upcoming campaigns, pause/cancel the campaign, or
re-import the list with role accounts skipped.

## Resume

1. Admin → **Pairs & warmup** → `⋯` → **Resume**, enter a reason.
2. EMS lifts the KumoMTA suspension and the pair starts receiving messages again **within today's
   warmup cap**.
3. Watch the pair for the next hour on the Dashboard. If it auto-pauses again, stop and escalate.

If the cause was serious (blocklisting, reputation "Bad"), consider stepping the warmup back
instead of resuming at full volume: `⋯` → **Edit** → lower the **Warmup day** (e.g. back to the
start of the previous stage). The change is audited.

## Disable permanently

For an IP or domain that is burned (listed for weeks, reputation "Bad" that does not recover):
`⋯` → **Disable permanently**. The pair is never used again. Replacing it needs a new IP/domain
(DNS, PTR, warmup from day 1).
