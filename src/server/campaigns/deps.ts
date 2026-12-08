import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { redis } from "@/lib/redis";
import type { MtaConfig } from "@/server/mta/client";
import type { CampaignDeps } from "./service";

export function mtaConfig(): MtaConfig {
  const e = env();
  return { url: e.MTA_INJECT_URL, user: e.MTA_INJECT_USER, password: e.MTA_INJECT_PASSWORD };
}

export function campaignDeps(): CampaignDeps {
  return { db: prisma, redis: redis(), mta: mtaConfig() };
}
