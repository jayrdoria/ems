import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";

/** Admin: warmup plans with their stages (for assigning a plan to a pair). */
export const GET = apiRoute({ access: "admin" }, async () => ({
  plans: await prisma.warmupPlan.findMany({
    orderBy: { name: "asc" },
    include: { stages: { orderBy: { dayFrom: "asc" } } },
  }),
}));
