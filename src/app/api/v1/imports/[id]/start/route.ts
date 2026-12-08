import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { importIdParams, startImport, startImportSchema } from "@/server/import/service";

export const POST = apiRoute(
  { access: "user", params: importIdParams, body: startImportSchema },
  async (ctx) => ({
    import: await startImport(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id, ctx.body),
  }),
);
