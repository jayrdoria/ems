import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { apiRoute } from "@/server/api/handler";
import { listPairs } from "@/server/pairs/service";
import { resolveRange } from "@/server/stats/scope-stats";

export const GET = apiRoute({ access: "user" }, async () => {
  const { from, to } = resolveRange({});
  return { pairs: await listPairs({ db: prisma, redis: redis() }, from, to) };
});
