# Cloudflare DNS + Email Routing (D3, D9)

Your 11 domains stay registered where you bought them. Only their **DNS** moves to Cloudflare, so
EMS can create the ~100 records itself instead of you typing them.

Time: about 1 hour of clicking, then up to a few hours of waiting for nameservers.

## 1. Account

1. Sign up at <https://dash.cloudflare.com/sign-up> (free). Use a company email if you can.
2. **My Profile → Authentication → Two-Factor Authentication**: turn it on.
3. Later: **Manage Account → Members** → invite a second admin so you are not the only key holder.

## 2. Add the 11 domains

For each of `extremetop.site, fortuner.world, juke.fit, santafe.fit, santafe.ink, spresso.fit,
spresso.life, spresso.site, starex.ink, starex.world, wigo.live`:

1. **Add a domain** → type the domain → **Free** plan → continue.
2. Cloudflare imports existing records. **Delete any imported A/MX/TXT records you don't need**
   (parking pages, the registrar's default mail): EMS creates its own and never overwrites records
   it did not create.
3. Cloudflare shows **two nameservers** (e.g. `ada.ns.cloudflare.com`). Keep that tab open.

## 3. Switch nameservers at the registrar

At the registrar where the domains were bought, for each domain: **DNS / Nameservers → Custom** →
paste Cloudflare's two nameservers → save. Turn **DNSSEC off** at the registrar first if it is on
(you can enable it in Cloudflare afterwards).

Cloudflare emails you when each domain is **Active** (minutes to a few hours).

## 4. API token for EMS

1. **My Profile → API Tokens → Create Token → "Edit zone DNS"** template.
2. **Zone Resources**: Include → Specific zone → add all 11 domains.
3. **Create Token** → copy it once.
4. On the app server: `sudo nano /opt/ems/.env` → paste after `DNS_PROVIDER_API_TOKEN=` → save.

Never paste the token into chat, a ticket or a file in the repo.

## 5. Email Routing (postmaster@, abuse@, replies, DMARC reports → your mailbox)

For **each** domain:

1. **Email → Email Routing → Get started / Enable**. Let it add its MX and TXT records.
2. **Destination addresses → Add** your own mailbox and click the link in the verification email
   (only needed once).
3. **Routing rules → Catch-all address → Send to** your mailbox → **Active**.

Then, once per domain, in **DNS → Records**: delete the TXT record on the domain itself that reads
`v=spf1 include:_spf.mx.cloudflare.net ~all`. EMS writes one SPF record that includes it
(two SPF records on one name are an error for receivers).

## 6. Let EMS create the records

On the app server (after pairs and DKIM keys exist, see [prod-app-server.md](prod-app-server.md)):

```sh
sudo ems dns:apply             # dry run: shows create / update / conflict per record
sudo ems dns:apply --apply     # writes them (DNS only, not proxied)
sudo ems dns:verify            # PASS/FAIL per domain (wait a few minutes after apply)
```

`conflict` lines are records that were already there: fix or delete them in the dashboard, then run
`dns:apply --apply` again. EMS never deletes anything.
