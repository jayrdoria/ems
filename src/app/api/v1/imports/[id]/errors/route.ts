import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { getImport, importErrorsCsv, importIdParams } from "@/server/import/service";

/** Rejected rows as a formula-safe CSV download. */
export const GET = apiRoute({ access: "user", params: importIdParams }, async (ctx) => {
  const job = await getImport(prisma, ctx.params.id);
  const safeName = job.fileName.replace(/[^\w.-]+/g, "_").replace(/\.csv$/i, "");
  return new Response(importErrorsCsv(prisma, job.id), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName}-errors.csv"`,
      "Cache-Control": "no-store",
    },
  });
});
