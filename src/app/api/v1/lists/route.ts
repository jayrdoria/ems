import { prisma } from "@/lib/db";
import { apiRoute, created } from "@/server/api/handler";
import { createList, createListSchema, listLists } from "@/server/contacts/service";

export const GET = apiRoute({ access: "user" }, async () => ({ lists: await listLists(prisma) }));

export const POST = apiRoute({ access: "user", body: createListSchema }, async (ctx) =>
  created({ list: await createList(prisma, { user: ctx.user, ip: ctx.ip }, ctx.body) }),
);
