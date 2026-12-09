#!/usr/bin/env sh
# Browser happy path (phase 11). Run from the host with the dev stack up:
#   sh scripts/e2e-ui.sh            # extra args go to `playwright test`
set -eu
docker compose exec -T app pnpm e2e:setup
docker compose --profile e2e run --rm e2e "$@"
