#!/bin/sh
# Local KumoMTA entrypoint: create test DKIM keys on first start, fix volume ownership,
# then hand over to the image's own runner (which drops privileges to the kumod user).
set -eu

KEY_DIR=/var/lib/kumo-dkim
mkdir -p "$KEY_DIR" /var/spool/kumomta /var/log/kumomta

for domain in ${KUMO_DKIM_DOMAINS:-}; do
  if [ ! -f "$KEY_DIR/$domain.key" ]; then
    openssl genrsa -out "$KEY_DIR/$domain.key" 2048 2>/dev/null
    openssl rsa -in "$KEY_DIR/$domain.key" -pubout -out "$KEY_DIR/$domain.pub" 2>/dev/null
    echo "generated test DKIM key for $domain"
  fi
done

chown -R kumod:kumod "$KEY_DIR" /var/spool/kumomta /var/log/kumomta
chmod 600 "$KEY_DIR"/*.key 2>/dev/null || true
chmod 644 "$KEY_DIR"/*.pub 2>/dev/null || true

exec /opt/kumomta/sbin/docker-runner.sh
