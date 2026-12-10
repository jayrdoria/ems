# syntax=docker/dockerfile:1.7

# ---- base: Node 22 LTS + pnpm via corepack ----
FROM node:22-alpine AS base
RUN apk add --no-cache libc6-compat openssl
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_HOME=/usr/local/share/corepack
RUN corepack enable
WORKDIR /app

# ---- dev: source is bind-mounted, node_modules lives in a named volume ----
FROM base AS dev
# Store lives inside the node_modules volume: same filesystem (hardlinks work),
# and nothing is written to the bind-mounted project folder.
ENV NODE_ENV=development \
    WATCHPACK_POLLING=true \
    npm_config_store_dir=/app/node_modules/.pnpm-store
COPY package.json pnpm-lock.yaml ./
RUN corepack install
EXPOSE 3000
CMD ["sh", "-c", "pnpm install --frozen-lockfile && pnpm dev --hostname 0.0.0.0"]

# ---- deps: production install for the build ----
FROM base AS deps
COPY package.json pnpm-lock.yaml prisma.config.ts ./
COPY prisma ./prisma
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --store-dir /pnpm/store

# ---- build ----
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build

# ---- web (production): standalone Next.js output, non-root (uid 1001) ----
FROM node:22-alpine AS web
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs \
 && mkdir -p /data/uploads && chown 1001:1001 /data/uploads
COPY --from=build --chown=nextjs:nodejs /app/public ./public
COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static
USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "server.js"]

# ---- ops (production): worker + CLIs (pairs, dkim, dns, mta/nginx config) + migrations ----
# Full dependencies, TypeScript run by tsx. The worker runs as uid 1001; one-off admin commands
# run as root inside their own container (deploy/bin/ems) so they can write the shared volumes.
# The image also carries deploy/ and infra/, which the deploy script extracts on the server.
FROM base AS ops
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN corepack install \
 && pnpm exec prisma generate \
 && addgroup -S -g 1001 ems && adduser -S -u 1001 -G ems ems \
 && mkdir -p /data/uploads /data/kumo-config /data/kumo-dkim /data/nginx-conf \
 && chown 1001:1001 /data/uploads
USER ems
CMD ["pnpm", "worker"]
