import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { apiRoute, created } from "@/server/api/handler";
import { authPolicy } from "@/server/auth/policy";
import { inviteUser, inviteUserSchema, listUsers } from "@/server/users/service";

export const GET = apiRoute({ access: "admin" }, async () => ({ users: await listUsers(prisma) }));

export const POST = apiRoute({ access: "admin", body: inviteUserSchema }, async (ctx) =>
  created({
    user: await inviteUser(prisma, authPolicy(env()), { user: ctx.user, ip: ctx.ip }, ctx.body),
  }),
);
