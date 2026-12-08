import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { z } from "zod";
import { logger } from "@/lib/logger";

/**
 * Fast "should we stop sending?" checks for the injectors (once per message):
 *   ems:killswitch           "1" | "0"   (global; source of truth is AppSetting sending.killSwitch)
 *   ems:campaign:{id}:stop   "PAUSED" | "CANCELLED"   (deleted on resume)
 * Any Redis error means STOP: sending must fail safe.
 */
export const KILL_SWITCH_KEY = "ems:killswitch";
export const KILL_SWITCH_SETTING = "sending.killSwitch";
export const campaignStopKey = (campaignId: string) => `ems:campaign:${campaignId}:stop`;

export const killSwitchValue = z.object({
  active: z.boolean(),
  reason: z.string().max(500).nullable().default(null),
  changedBy: z.string().nullable().default(null),
  changedAt: z.string().nullable().default(null),
});
export type KillSwitch = z.infer<typeof killSwitchValue>;

export async function readKillSwitch(db: PrismaClient): Promise<KillSwitch> {
  const row = await db.appSetting.findUnique({ where: { key: KILL_SWITCH_SETTING } });
  const parsed = killSwitchValue.safeParse(row?.value);
  return parsed.success
    ? parsed.data
    : { active: false, reason: null, changedBy: null, changedAt: null };
}

/** True when sending must halt globally. Re-hydrates Redis from the DB if the key is missing. */
export async function isKillSwitchActive(db: PrismaClient, redis: Redis): Promise<boolean> {
  try {
    const cached = await redis.get(KILL_SWITCH_KEY);
    if (cached !== null) return cached === "1";
    const { active } = await readKillSwitch(db);
    await redis.set(KILL_SWITCH_KEY, active ? "1" : "0");
    return active;
  } catch (err) {
    logger.error("kill switch check failed; halting", { err });
    return true;
  }
}

/** Per-message check in the injector: kill switch or this campaign paused/cancelled. */
export async function shouldStop(redis: Redis, campaignId: string): Promise<string | null> {
  try {
    const [kill, campaign] = await redis.mget(KILL_SWITCH_KEY, campaignStopKey(campaignId));
    if (kill === "1") return "kill switch";
    if (campaign) return `campaign ${campaign.toLowerCase()}`;
    return null;
  } catch (err) {
    logger.error("stop flag check failed; stopping", { err });
    return "stop flags unavailable";
  }
}
