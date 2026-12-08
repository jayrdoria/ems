import Redis from "ioredis";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

const globalForRedis = globalThis as unknown as { redis?: Redis };

/**
 * Shared connection for app commands (rate limits, caps, flags). BullMQ gets its own connections.
 * Commands sent before the first connect are queued (offline queue on); a dead or hung Redis
 * still fails fast through commandTimeout + maxRetriesPerRequest, so callers' fail-open /
 * fail-closed rules apply instead of requests hanging.
 */
export function redis(): Redis {
  if (!globalForRedis.redis) {
    const client = new Redis(env().REDIS_URL, {
      maxRetriesPerRequest: 2,
      commandTimeout: 2_000,
      connectTimeout: 5_000,
    });
    client.on("error", (err: unknown) => logger.error("redis error", { err }));
    globalForRedis.redis = client;
  }
  return globalForRedis.redis;
}
