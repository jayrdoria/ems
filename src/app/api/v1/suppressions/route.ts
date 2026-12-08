import { prisma } from "@/lib/db";
import { apiRoute, created, noContent } from "@/server/api/handler";
import {
  addSuppression,
  addSuppressionSchema,
  listSuppressions,
  removeSuppression,
  removeSuppressionQuery,
  suppressionQuerySchema,
} from "@/server/contacts/service";

export const GET = apiRoute({ access: "user", query: suppressionQuerySchema }, async (ctx) =>
  listSuppressions(prisma, ctx.query),
);

/** Any user can suppress an address (safe direction). */
export const POST = apiRoute({ access: "user", body: addSuppressionSchema }, async (ctx) =>
  created({ suppression: await addSuppression(prisma, { user: ctx.user, ip: ctx.ip }, ctx.body) }),
);

/** Admin only, and never for unsubscribes or complaints. `?email=` keeps addresses out of paths. */
export const DELETE = apiRoute({ access: "admin", query: removeSuppressionQuery }, async (ctx) => {
  await removeSuppression(prisma, { user: ctx.user, ip: ctx.ip }, ctx.query.email);
  return noContent();
});
