import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";

export const auditQuerySchema = z.object({
  /** id of the last row of the previous page (keyset, newest first). */
  before: z.string().regex(/^\d+$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Prefix, e.g. "campaign." or "auth.login". */
  action: z.string().trim().max(100).optional(),
  entityType: z.string().trim().max(50).optional(),
  actorId: z.string().uuid().optional(),
});

export interface AuditEntryDto {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Prisma.JsonValue;
  ip: string | null;
  createdAt: string;
  actor: { id: string; email: string; name: string | null } | null;
}

/** Newest first, keyset-paginated by id (BigInt, sent as a string). */
export async function listAuditLog(db: PrismaClient, q: z.infer<typeof auditQuerySchema>) {
  const rows = await db.auditLog.findMany({
    where: {
      ...(q.before ? { id: { lt: BigInt(q.before) } } : {}),
      ...(q.action ? { action: { startsWith: q.action } } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.actorId ? { actorId: q.actorId } : {}),
    },
    orderBy: { id: "desc" },
    take: q.limit + 1,
    include: { actor: { select: { id: true, email: true, name: true } } },
  });
  const page = rows.slice(0, q.limit);
  return {
    entries: page.map((r): AuditEntryDto => ({
      id: r.id.toString(),
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      metadata: r.metadata,
      ip: r.ip,
      createdAt: r.createdAt.toISOString(),
      actor: r.actor,
    })),
    nextBefore: rows.length > q.limit ? (page[page.length - 1]?.id.toString() ?? null) : null,
  };
}
