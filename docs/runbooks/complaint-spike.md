# Runbook: complaint spike

A **complaint** is a recipient pressing "Report spam". Mailbox providers send these back to us as
feedback reports; EMS records them, suppresses the address forever, and counts them per pair.
Gmail starts filtering a sender at around **0.3%** complaints; EMS's own limits are stricter.

| Rate (complaints / delivered)         | Meaning  | What EMS does                                    |
| ------------------------------------- | -------- | ------------------------------------------------ |
| < 0.1%                                | normal   | nothing                                          |
| ≥ 0.1% for a day                      | warning  | nightly warmup gate steps the pair's warmup back |
| > 0.2% (after 200+ attempts that day) | serious  | the pair is **paused automatically**             |
| > 0.3% for a day                      | critical | nightly gate pauses the pair                     |

## 1. Stop the damage (minutes)

- **One campaign** is the source (its Complaints tile is far above the others):
  open the campaign → **Pause** (or **Cancel** if it should never continue).
- **Several campaigns or unclear**: Admin → **Settings** → **Halt all sending** (kill switch),
  with a reason. Every campaign stops before its next message and KumoMTA holds queued mail.
  Nothing is lost; resuming continues where it stopped.

## 2. Find the cause (same day)

1. Dashboard → **Recent campaigns** and **By brand**: which campaign / brand has the complaints?
2. Open the campaign: which list? When was that list imported, and from where?
   (Lists → the list → **Recent imports**, and the import report.)
3. Typical causes:
   - a list without real consent (bought, scraped, very old), see EMS-PLAN OQ-5/OQ-6
   - the wrong list or brand selected for a campaign
   - unexpected frequency (several campaigns to the same people in a short time)
   - a misleading subject line or no visible unsubscribe link
4. Audit log (Admin → Audit log, filter "Campaigns"): who scheduled it, when.

## 3. Recover

1. Fix the cause (exclude the list, correct the brand, slow down frequency).
2. Affected pairs: follow `pause-pair.md` → "Resume". Consider stepping their warmup back.
3. Lift the kill switch (Admin → Settings → **Resume sending**) once the bad campaign is cancelled.
4. Watch complaints on the Dashboard for the next 24 hours.

## Notes

- Complaining addresses are suppressed permanently and **cannot** be un-suppressed (by design).
- Gmail sends complaint data only in aggregate (Postmaster Tools, via the `Feedback-ID` header we
  add), not per address. A Gmail spike shows in Postmaster before it shows in EMS.
