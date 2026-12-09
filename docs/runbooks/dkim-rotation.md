# Runbook: rotate a domain's DKIM key

DKIM is a signature KumoMTA adds to every message; receivers check it against a public key the
domain publishes in DNS at `<selector>._domainkey.<domain>`. Rotating means: publish a new key
under a **new selector**, switch signing to it, then retire the old one. Done this way there is
no moment when mail is signed with a key that receivers cannot find.

Rotate yearly, and immediately if a private key may have leaked.

Current state: every domain signs with selector `ems1` (`infra/kumomta/policy/dkim_data.toml`;
`SendingDomain.dkimSelector` in the database).

## 1. Generate the new key (on the MTA server)

```sh
DOMAIN=sender1.example         # the sending domain
SEL=ems2                       # next selector: ems1 → ems2 → ems3 …
KEY_DIR=/var/lib/kumo-dkim     # mounted into the kumomta container
openssl genrsa -out "$KEY_DIR/$DOMAIN.$SEL.key" 2048
openssl rsa -in "$KEY_DIR/$DOMAIN.$SEL.key" -pubout -out "$KEY_DIR/$DOMAIN.$SEL.pub"
chown kumod:kumod "$KEY_DIR/$DOMAIN.$SEL".*; chmod 600 "$KEY_DIR/$DOMAIN.$SEL.key"

# The DNS TXT value: the public key without header lines or line breaks
echo "v=DKIM1; k=rsa; p=$(grep -v -- '-----' "$KEY_DIR/$DOMAIN.$SEL.pub" | tr -d '\n')"
```

The private key never leaves the server and never goes into git.

## 2. Publish the new public key

At the DNS provider, add a TXT record `ems2._domainkey.sender1.example` with the value printed
above. Keep the `ems1` record. Check from outside:

```sh
dig +short TXT ems2._domainkey.sender1.example @1.1.1.1
```

Wait at least the record's TTL (and an hour minimum) so resolvers everywhere see it.

## 3. Switch signing

1. In `infra/kumomta/policy/dkim_data.toml`, for the domain:

   ```toml
   [domain."sender1.example"]
   selector = "ems2"
   filename = "/var/lib/kumo-dkim/sender1.example.ems2.key"
   ```

2. Restart KumoMTA: `docker compose restart kumomta`. Queued mail stays in the spool.
3. Update the database so EMS's records match: set `dkim_selector = 'ems2'` for the domain
   (`UPDATE sending_domain SET dkim_selector = 'ems2' WHERE name = 'sender1.example';`).
4. Verify: send a template **test** (Templates → Send test) to a Gmail inbox → "Show original" →
   `DKIM: PASS with domain sender1.example`, and the `DKIM-Signature` header has `s=ems2`.

## 4. Retire the old key (after 7 days)

Messages signed with `ems1` may still be checked for a few days (delayed delivery, forwarding).
After 7 days remove the `ems1._domainkey` TXT record and delete the old private key file.

## If a key leaked

Do steps 1–3 immediately, then remove the old TXT record right away (accepting that a few
in-flight messages will fail DKIM): a leaked key lets anyone sign mail as the domain.
