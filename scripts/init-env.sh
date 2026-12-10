#!/usr/bin/env sh
# First-time local setup: create .env from .env.example with fresh random secrets and the
# matching connection URLs. Refuses to overwrite an existing .env. Local development only.
#   sh scripts/init-env.sh [admin-email]
set -eu
cd "$(dirname "$0")/.."
if [ -f .env ]; then
  echo ".env already exists; not touching it." >&2
  exit 1
fi
rand() { openssl rand -hex "$1"; }
PG_PASSWORD=$(rand 24)
REDIS_PASSWORD=$(rand 24)
ADMIN=${1:-admin@ems.test}

sed \
  -e "s|^AUTH_SECRET=.*|AUTH_SECRET=$(rand 32)|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$PG_PASSWORD|" \
  -e "s|^DATABASE_URL=.*|DATABASE_URL=postgresql://ems:$PG_PASSWORD@postgres:5432/ems|" \
  -e "s|^TEST_DATABASE_URL=.*|TEST_DATABASE_URL=postgresql://ems:$PG_PASSWORD@postgres:5432/ems_test|" \
  -e "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$REDIS_PASSWORD|" \
  -e "s|^REDIS_URL=.*|REDIS_URL=redis://:$REDIS_PASSWORD@redis:6379/0|" \
  -e "s|^TEST_REDIS_URL=.*|TEST_REDIS_URL=redis://:$REDIS_PASSWORD@redis:6379/1|" \
  -e "s|^MTA_INJECT_PASSWORD=.*|MTA_INJECT_PASSWORD=$(rand 24)|" \
  -e "s|^MTA_WEBHOOK_SECRET=.*|MTA_WEBHOOK_SECRET=$(rand 32)|" \
  -e "s|^TOKEN_SIGNING_SECRET=.*|TOKEN_SIGNING_SECRET=$(rand 48)|" \
  -e "s|^KUMO_PROXY_PASSWORD=.*|KUMO_PROXY_PASSWORD=$(rand 24)|" \
  -e "s|^ADMIN_EMAILS=.*|ADMIN_EMAILS=$ADMIN|" \
  .env.example > .env
echo "Created .env (admin: $ADMIN). Secrets are random and local to this machine."
