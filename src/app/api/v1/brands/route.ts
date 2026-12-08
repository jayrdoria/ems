import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";

export const GET = apiRoute({ access: "user" }, async () => ({
  brands: await prisma.brand.findMany({
    orderBy: { name: "asc" },
    select: { id: true, slug: true, name: true, fromName: true, fromLocalPart: true },
  }),
}));
