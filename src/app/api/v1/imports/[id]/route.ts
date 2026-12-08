import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { getImport, importIdParams } from "@/server/import/service";

/** Progress and report counts (poll while status is PENDING/RUNNING). */
export const GET = apiRoute({ access: "user", params: importIdParams }, async (ctx) => ({
  import: await getImport(prisma, ctx.params.id),
}));
