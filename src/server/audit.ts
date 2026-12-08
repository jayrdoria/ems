import type { Prisma, PrismaClient } from "@prisma/client";

export interface AuditEntry {
  actorId?: string | null;
  /** dot.separated verb, e.g. "user.invite", "auth.login_failed", "pair.pause" */
  action: string;
  entityType: string;
  entityId?: string | null;
  /** Never put secrets or full message bodies here. */
  metadata?: Prisma.InputJsonObject;
  ip?: string | null;
}

type Db = Pick<PrismaClient, "auditLog"> | Prisma.TransactionClient;

export async function audit(db: Db, entry: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      actorId: entry.actorId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
    },
  });
}
