import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { auditQuerySchema, listAuditLog } from "@/server/audit-log/service";

/** Admin: who did what, newest first. ?before=<id>&action=<prefix>&entityType=&actorId= */
export const GET = apiRoute({ access: "admin", query: auditQuerySchema }, async (ctx) =>
  listAuditLog(prisma, ctx.query),
);
