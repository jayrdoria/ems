import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { cancelImport, importIdParams } from "@/server/import/service";

export const POST = apiRoute({ access: "user", params: importIdParams }, async (ctx) => ({
  import: await cancelImport(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id),
}));
