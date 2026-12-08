import { Prisma, SuppressionReason, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { badRequest, conflict, notFound } from "@/server/api/errors";
import { audit } from "@/server/audit";
import type { SessionUser } from "@/server/auth/session";
import { normalizeEmail } from "@/server/import/normalize";

interface Actor {
  user: SessionUser;
  ip: string;
}

export const idParams = z.object({ id: z.string().uuid() });
export const memberParams = z.object({ id: z.string().uuid(), contactId: z.string().uuid() });

const pageQuery = {
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
};

// ───────────── Lists ─────────────

export const createListSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    brandId: z.string().uuid().nullable().optional(),
  })
  .strict();

export const updateListSchema = createListSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export async function listLists(db: PrismaClient) {
  const lists = await db.contactList.findMany({
    orderBy: { name: "asc" },
    take: 500,
    include: {
      brand: { select: { id: true, slug: true, name: true } },
      _count: { select: { memberships: true } },
    },
  });
  return lists.map(({ _count, ...l }) => ({ ...l, memberCount: _count.memberships }));
}

export async function getList(db: PrismaClient, id: string) {
  const list = await db.contactList.findUnique({
    where: { id },
    include: {
      brand: { select: { id: true, slug: true, name: true } },
      _count: { select: { memberships: true } },
    },
  });
  if (!list) throw notFound("List");
  const { _count, ...rest } = list;
  return { ...rest, memberCount: _count.memberships };
}

export async function createList(
  db: PrismaClient,
  actor: Actor,
  input: z.infer<typeof createListSchema>,
) {
  const list = await db.contactList.create({
    data: { ...input, brandId: input.brandId ?? null, createdById: actor.user.id },
  });
  await audit(db, {
    actorId: actor.user.id,
    action: "list.create",
    entityType: "contact_list",
    entityId: list.id,
    metadata: { name: list.name },
    ip: actor.ip,
  });
  return list;
}

export async function updateList(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: z.infer<typeof updateListSchema>,
) {
  const list = await db.contactList.update({ where: { id }, data: input });
  await audit(db, {
    actorId: actor.user.id,
    action: "list.update",
    entityType: "contact_list",
    entityId: id,
    metadata: { changes: input },
    ip: actor.ip,
  });
  return list;
}

/** Refused while a campaign uses the list (campaign history must stay intact). */
export async function deleteList(db: PrismaClient, actor: Actor, id: string): Promise<void> {
  const used = await db.campaign.count({ where: { listId: id } });
  if (used > 0) throw conflict("This list is used by a campaign and cannot be deleted");
  const running = await db.importJob.count({
    where: { listId: id, status: { in: ["PENDING", "RUNNING"] } },
  });
  if (running > 0) throw conflict("An import into this list is still running");
  await db.contactList.delete({ where: { id } });
  await audit(db, {
    actorId: actor.user.id,
    action: "list.delete",
    entityType: "contact_list",
    entityId: id,
    ip: actor.ip,
  });
}

export async function removeMember(
  db: PrismaClient,
  actor: Actor,
  listId: string,
  contactId: string,
) {
  await db.listMembership.delete({ where: { listId_contactId: { listId, contactId } } });
  await audit(db, {
    actorId: actor.user.id,
    action: "list.remove_member",
    entityType: "contact_list",
    entityId: listId,
    metadata: { contactId },
    ip: actor.ip,
  });
}

// ───────────── Contacts ─────────────

export const contactQuerySchema = z.object({
  ...pageQuery,
  listId: z.string().uuid().optional(),
  /** Email prefix search (lowercased). */
  q: z.string().trim().toLowerCase().max(254).optional(),
});

/** Keyset pagination by id (stable, no OFFSET scans). */
export async function listContacts(db: PrismaClient, query: z.infer<typeof contactQuerySchema>) {
  const where: Prisma.ContactWhereInput = {
    ...(query.listId ? { memberships: { some: { listId: query.listId } } } : {}),
    ...(query.q ? { email: { startsWith: query.q } } : {}),
  };
  const rows = await db.contact.findMany({
    where,
    orderBy: { id: "asc" },
    take: query.limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, query.limit);
  const emails = page.map((c) => c.email);
  const suppressed = new Set(
    (
      await db.suppression.findMany({ where: { email: { in: emails } }, select: { email: true } })
    ).map((s) => s.email),
  );
  return {
    contacts: page.map((c) => ({ ...c, suppressed: suppressed.has(c.email) })),
    nextCursor: rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
  };
}

export async function getContact(db: PrismaClient, id: string) {
  const contact = await db.contact.findUnique({
    where: { id },
    include: { memberships: { include: { list: { select: { id: true, name: true } } } } },
  });
  if (!contact) throw notFound("Contact");
  const suppression = await db.suppression.findUnique({ where: { email: contact.email } });
  return { ...contact, suppression };
}

// ───────────── Suppressions (global, D-7) ─────────────

export const suppressionQuerySchema = z.object({
  limit: pageQuery.limit,
  /** Email of the last row of the previous page (keyset). */
  after: z.string().trim().toLowerCase().max(254).optional(),
  q: z.string().trim().toLowerCase().max(254).optional(),
  reason: z.nativeEnum(SuppressionReason).optional(),
});

export const addSuppressionSchema = z
  .object({ email: z.string().trim().max(254), note: z.string().trim().max(200).optional() })
  .strict();

export const removeSuppressionQuery = z.object({ email: z.string().trim().max(254) });

export async function listSuppressions(
  db: PrismaClient,
  query: z.infer<typeof suppressionQuerySchema>,
) {
  const rows = await db.suppression.findMany({
    where: {
      ...(query.reason ? { reason: query.reason } : {}),
      ...(query.q || query.after
        ? {
            email: {
              ...(query.q ? { startsWith: query.q } : {}),
              ...(query.after ? { gt: query.after } : {}),
            },
          }
        : {}),
    },
    orderBy: { email: "asc" },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  return {
    suppressions: page,
    nextAfter: rows.length > query.limit ? (page[page.length - 1]?.email ?? null) : null,
  };
}

export async function addSuppression(
  db: PrismaClient,
  actor: Actor,
  input: z.infer<typeof addSuppressionSchema>,
) {
  const email = normalizeEmail(input.email);
  if (!email) throw badRequest("Invalid email address");
  const row = await db.suppression.upsert({
    where: { email },
    update: {},
    create: {
      email,
      reason: "MANUAL",
      source: input.note ? `admin: ${input.note}` : "admin",
      createdById: actor.user.id,
    },
  });
  await audit(db, {
    actorId: actor.user.id,
    action: "suppression.add",
    entityType: "suppression",
    entityId: email,
    ip: actor.ip,
  });
  return row;
}

/**
 * Admin only. Unsubscribes and complaints are a recipient's explicit choice: removing them
 * is refused here entirely (EMS-PLAN §3.2); only manual/import/bounce entries can be lifted.
 */
export async function removeSuppression(
  db: PrismaClient,
  actor: Actor,
  rawEmail: string,
): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw badRequest("Invalid email address");
  const row = await db.suppression.findUnique({ where: { email } });
  if (!row) throw notFound("Suppression");
  if (row.reason === "UNSUBSCRIBE" || row.reason === "COMPLAINT") {
    throw conflict("Unsubscribes and complaints cannot be removed");
  }
  await db.suppression.delete({ where: { email } });
  await audit(db, {
    actorId: actor.user.id,
    action: "suppression.remove",
    entityType: "suppression",
    entityId: email,
    metadata: { reason: row.reason },
    ip: actor.ip,
  });
}
