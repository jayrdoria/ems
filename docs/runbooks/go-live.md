# Go-live: from "set up" to the first real email

Do this only when the business items are done: written OK from Leaseweb for bulk email (OQ-3),
list origin + consent confirmed (OQ-5), real From/Reply-To/postal address per brand (OQ-8).

## 1. Before the first real email

```sh
ssh ems-app
sudo ems golive:check
```

Every line must be PASS (WARN lines are reminders, SKIP only appears off the server). It checks:
the deploy environment, pairs/DKIM/KumoMTA config, alerts, brand identity, warmup plan, DNS + PTR +
DKIM + DMARC per pair, https on the app and every tracking host, that `mx.extremetop.site:25`
accepts bounces (without sending anything), and that every KumoProxy answers.

Also once: `sudo ems alert:send --test` → the test alert must arrive in your mailbox.

## 2. Register with the mailbox providers (once, before sending)

| Provider               | Where                                                    | What                                                                                                                                                                                                                              |
| ---------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gmail Postmaster Tools | <https://postmaster.google.com>                          | Add each sending domain; Google shows a `google-site-verification=…` TXT: add it in Cloudflare (DNS → Add record → TXT on the domain). EMS never touches that record. Reputation and spam rate appear after a few days of volume. |
| Microsoft SNDS + JMRP  | <https://sendersupport.olc.protection.outlook.com/snds/> | Request access for the range 82.192.91.30–82.192.91.39; pick the postmaster address that reaches your mailbox. In JMRP (same site) set the report address to `fbl@bounce.<domain>` so complaints flow into EMS automatically.     |
| Yahoo CFL              | <https://senders.yahooinc.com/complaint-feedback-loop/>  | Register each DKIM domain; report address `fbl@bounce.<domain>` (KumoMTA reads the reports and EMS suppresses the complainer).                                                                                                    |
| DMARC reports          | your mailbox (Email Routing, D9)                         | Daily XML reports from Gmail/Yahoo/Microsoft. Make a mail filter for them; open one now and then: "fail" rows mean something sends as your domain without SPF/DKIM.                                                               |

## 3. Pair 1 and the first test emails

1. **Admin → Pairs → pair 1 (fortuner.world) → Activate.** Warmup day 1 = 200 emails today.
2. **Admin → Settings → Test-send inboxes**: your Gmail, Outlook.com and Yahoo test addresses, plus
   the address from <https://www.mail-tester.com> (it changes each visit).
3. Open a template → **Test send** to them.
4. In each inbox, open the message → "Show original" / "View source" and check:
   `spf=pass`, `dkim=pass`, `dmarc=pass`, and that it came from `mail1.fortuner.world`.
   Note where it landed (inbox / promotions / spam). mail-tester: aim for 9/10 or better.
5. Anything not "pass": stop, run `sudo ems dns:verify --domain fortuner.world`, fix, test again.

## 4. First real send (day 1)

- A small campaign to your **most engaged, consented** contacts (opened or bought recently).
  Pair 1 sends at most 200 today; the rest waits for tomorrow automatically.
- Watch the dashboard for 24–48 h: hard bounces < 2%, complaints < 0.1%. EMS pauses a pair by itself
  above 2% bounces / 0.2% complaints and emails you.

## 5. Adding pairs (warmup)

| When                                                           | Do                                                                                                   |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Pair 1 clean for 2–3 days                                      | Activate pairs 2–4 (stage A).                                                                        |
| Stage A clean for 2–3 weeks (no step-backs, Postmaster "High") | Activate pairs 5–8 (stage B), one every day or two.                                                  |
| Stage B clean                                                  | Activate pair 9. Pair 10 (.39) stays in reserve (D11).                                               |
| 4–6 weeks clean on a domain                                    | Tighten its DMARC to `p=quarantine` (a code change to `buildRecords`, then `ems dns:apply --apply`). |

Each pair climbs from 200/day to 30,000/day (day 29) and 35,000/day (day 36) by itself, only on
clean days. Full 300k/day: roughly 6–8 weeks.

## 6. Daily, during warmup (5 minutes)

- Dashboard: warnings panel, complaint and bounce rates per pair, warmup day per pair.
- Gmail Postmaster: domain/IP reputation (High/Medium is fine; Low → pause that pair).
- Your mailbox: any EMS alert, any blocklist alert ([blocklist-hit.md](blocklist-hit.md)).
- If complaints rise: [complaint-spike.md](complaint-spike.md).
