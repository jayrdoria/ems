import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { contactQuerySchema, listContacts } from "@/server/contacts/service";

export const GET = apiRoute({ access: "user", query: contactQuerySchema }, async (ctx) =>
  listContacts(prisma, ctx.query),
);
