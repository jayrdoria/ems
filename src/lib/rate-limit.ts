import type Redis from "ioredis";
import { randomUUID } from "node:crypto";
import { logger } from "@/lib/logger";

export interface RateLimitRule {
  /** Logical bucket name, e.g. "api", "login:ip". */
  name: string;
  limit: number;
  windowMs: number;
  /** What to do when Redis is unavailable. "deny" for login/security-sensitive buckets. */
  onError?: "allow" | "deny";
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Epoch ms when the oldest counted hit leaves the window. */
  resetAt: number;
}

/**
 * Sliding-window log in a sorted set, atomic in one Lua call:
 * drop hits older than the window, count, add this hit only if under the limit.
 */
const SLIDING_WINDOW = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
local allowed = 0
if count < limit then
  redis.call('ZADD', key, now, member)
  count = count + 1
  allowed = 1
end
redis.call('PEXPIRE', key, window)
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local reset = now + window
if oldest[2] then reset = tonumber(oldest[2]) + window end
return { allowed, count, reset }
`;

export async function rateLimit(
  client: Redis,
  rule: RateLimitRule,
  identifier: string,
  { prefix = "ems:rl", now = Date.now() }: { prefix?: string; now?: number } = {},
): Promise<RateLimitResult> {
  const key = `${prefix}:${rule.name}:${identifier}`;
  try {
    const [allowed, count, reset] = (await client.eval(
      SLIDING_WINDOW,
      1,
      key,
      now,
      rule.windowMs,
      rule.limit,
      `${now}:${randomUUID()}`,
    )) as [number, number, number];
    return {
      allowed: allowed === 1,
      limit: rule.limit,
      remaining: Math.max(0, rule.limit - count),
      resetAt: reset,
    };
  } catch (err) {
    const allowed = (rule.onError ?? "allow") === "allow";
    logger.error("rate limiter unavailable", { rule: rule.name, failOpen: allowed, err });
    return { allowed, limit: rule.limit, remaining: 0, resetAt: now + rule.windowMs };
  }
}

/** Standard headers for a rate-limited response. */
export function rateLimitHeaders(
  result: RateLimitResult,
  now = Date.now(),
): Record<string, string> {
  const headers: Record<string, string> = {
    "RateLimit-Limit": String(result.limit),
    "RateLimit-Remaining": String(result.remaining),
    "RateLimit-Reset": String(Math.max(0, Math.ceil((result.resetAt - now) / 1000))),
  };
  if (!result.allowed) headers["Retry-After"] = headers["RateLimit-Reset"] ?? "60";
  return headers;
}

/** Buckets used across the app (one place to tune). */
export const RATE_LIMITS = {
  api: { name: "api", limit: 600, windowMs: 60_000 },
  loginIp: { name: "login:ip", limit: 20, windowMs: 15 * 60_000, onError: "deny" },
  loginEmail: { name: "login:email", limit: 5, windowMs: 15 * 60_000, onError: "deny" },
  upload: { name: "upload", limit: 30, windowMs: 60 * 60_000 },
} as const satisfies Record<string, RateLimitRule>;

const PEEK = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
return redis.call('ZCARD', key)
`;

/**
 * Read-only check: is this identifier already at the limit? Pair it with `rateLimit` to count
 * only the attempts that should count (e.g. failed logins), not every request.
 */
export async function isRateLimited(
  client: Redis,
  rule: RateLimitRule,
  identifier: string,
  { prefix = "ems:rl", now = Date.now() }: { prefix?: string; now?: number } = {},
): Promise<boolean> {
  try {
    const count = Number(
      await client.eval(PEEK, 1, `${prefix}:${rule.name}:${identifier}`, now, rule.windowMs),
    );
    return count >= rule.limit;
  } catch (err) {
    const blocked = (rule.onError ?? "allow") === "deny";
    logger.error("rate limiter unavailable", { rule: rule.name, failOpen: !blocked, err });
    return blocked;
  }
}
