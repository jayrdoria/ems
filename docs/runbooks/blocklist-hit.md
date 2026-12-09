# Runbook: a sending IP or domain is on a blocklist

Blocklists (DNSBLs) are public lists of IPs and domains that sent spam. Many mailbox providers
reject or spam-folder mail from listed senders. A listing usually shows first as a jump in
**deferrals** or **bounces** with responses mentioning "blocked", "listed" or the list's name.

## 1. Confirm (15 minutes)

For the pair's IP `a.b.c.d`, query the lists with the octets reversed. Use the server's own
resolver: Spamhaus refuses queries from public resolvers such as 8.8.8.8.

```sh
IP=203.0.113.10                      # the pair's IP
REV=$(echo "$IP" | awk -F. '{print $4"."$3"."$2"."$1}')
for list in zen.spamhaus.org bl.spamcop.net b.barracudacentral.org dnsbl.sorbs.net psbl.surriel.com; do
  printf '%-26s ' "$list"; dig +short "$REV.$list" A | head -1 || true; echo
done
dig +short sender1.example.dbl.spamhaus.org A   # the pair's DOMAIN (Spamhaus DBL)
```

An empty answer = not listed. An answer like `127.0.0.x` = listed (the last octet says which
sub-list; look it up on the list's website).

Also check the deferral / bounce responses: Campaign page → Hard bounces / Delivered tiles, or
Admin → Pairs & warmup → the pair's live counters.

## 2. Contain

1. **Pause the pair** (`pause-pair.md`). Other pairs keep sending within their caps.
2. If several pairs are listed at once, halt everything: Admin → Settings → **Halt all sending**.

## 3. Fix the cause before delisting

Delisting without fixing the cause gets you relisted, often for longer.

- Which campaign was sending through the pair when it was listed? Check its list's origin and
  its complaint / hard bounce rates (`complaint-spike.md` step 2).
- Spam traps (old or invented addresses) hit → the list is stale or bought: stop using it.
- Check the server is not relaying for others: only the EMS app may inject into KumoMTA (its
  HTTP listener is not exposed; port 25 inbound only receives bounces / feedback).

## 4. Request delisting

Each list has a self-service lookup and removal page; search for the IP / domain there. Most
remove automatically after the sending stops (from hours to days); Spamhaus asks for the cause
and the fix. Keep the pair paused until it is delisted.

## 5. Resume carefully

After delisting: resume the pair and **step its warmup back** (Pairs & warmup → Edit → lower the
warmup day), so volume rebuilds gradually. Record the incident (date, list, cause, fix) in the
audit log reason fields and in the team's incident notes.
