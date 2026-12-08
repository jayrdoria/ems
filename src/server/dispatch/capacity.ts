import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { addUtcDays, formatUtcDay, utcDayStart } from "@/server/time";

/**
 * Daily send counters per pair and globally (ADR-0005), in Redis, reserved before injection
 * and released when a reserved message is not sent. Pair and global are checked and
 * incremented in one atomic Lua call, so concurrent dispatchers can never exceed either cap.
 */
const PREFIX = "ems:cap";
const TTL_SECONDS = 3 * 86_400;

export const pairKey = (day: string, pairId: string) => `${PREFIX}:${day}:pair:${pairId}`;
export const globalKey = (day: string) => `${PREFIX}:${day}:global`;

const RESERVE = `
local p = tonumber(redis.call('GET', KEYS[1]) or '0')
local g = tonumber(redis.call('GET', KEYS[2]) or '0')
local want = tonumber(ARGV[1])
local allowed = math.min(want, tonumber(ARGV[2]) - p, tonumber(ARGV[3]) - g)
if allowed <= 0 then return 0 end
redis.call('INCRBY', KEYS[1], allowed)
redis.call('INCRBY', KEYS[2], allowed)
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4]))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[4]))
return allowed
`;

const RELEASE = `
for i = 1, 2 do
  local v = tonumber(redis.call('GET', KEYS[i]) or '0')
  local n = math.min(v, tonumber(ARGV[1]))
  if n > 0 then redis.call('DECRBY', KEYS[i], n) end
end
return 1
`;

/** Reserves up to `wanted` sends on a pair for `day`. Returns how many were granted. */
export async function reserve(
  redis: Redis,
  day: string,
  pairId: string,
  wanted: number,
  caps: { pair: number; global: number },
): Promise<number> {
  if (wanted <= 0) return 0;
  const granted = await redis.eval(
    RESERVE,
    2,
    pairKey(day, pairId),
    globalKey(day),
    wanted,
    caps.pair,
    caps.global,
    TTL_SECONDS,
  );
  return Number(granted);
}

export async function release(
  redis: Redis,
  day: string,
  pairId: string,
  count: number,
): Promise<void> {
  if (count <= 0) return;
  await redis.eval(RELEASE, 2, pairKey(day, pairId), globalKey(day), count);
}

export async function usage(redis: Redis, day: string, pairIds: readonly string[]) {
  const values = await redis.mget(globalKey(day), ...pairIds.map((id) => pairKey(day, id)));
  return {
    global: Number(values[0] ?? 0),
    pairs: new Map(pairIds.map((id, i) => [id, Number(values[i + 1] ?? 0)])),
  };
}

/**
 * If Redis lost a counter (restart without AOF, flush), rebuild it from the database before
 * reserving, so a lost key can never reset today's cap to zero. SET NX keeps it race-free.
 */
export async function ensureCounters(
  db: PrismaClient,
  redis: Redis,
  now: Date,
  pairIds: readonly string[],
): Promise<void> {
  const day = formatUtcDay(now);
  const keys = [globalKey(day), ...pairIds.map((id) => pairKey(day, id))];
  const exists = await Promise.all(keys.map((k) => redis.exists(k)));
  if (exists.every((e) => e === 1)) return;

  const start = utcDayStart(now);
  const end = addUtcDays(start, 1);
  const rows = await db.$queryRaw<{ pair_id: string | null; n: bigint }[]>`
    SELECT pair_id, count(*) AS n FROM message
    WHERE (status = 'DISPATCHED' AND pair_id IS NOT NULL)
       OR (injected_at >= ${start} AND injected_at < ${end})
    GROUP BY pair_id`;
  const byPair = new Map(rows.map((r) => [r.pair_id, Number(r.n)]));
  const total = rows.reduce((sum, r) => sum + Number(r.n), 0);

  const multi = redis.multi();
  multi.set(globalKey(day), total, "EX", TTL_SECONDS, "NX");
  for (const id of pairIds)
    multi.set(pairKey(day, id), byPair.get(id) ?? 0, "EX", TTL_SECONDS, "NX");
  await multi.exec();
}
