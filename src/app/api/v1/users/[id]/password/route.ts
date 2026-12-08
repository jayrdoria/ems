import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { apiRoute } from "@/server/api/handler";
import { authPolicy } from "@/server/auth/policy";
import {
  removeUserPassword,
  setPasswordSchema,
  setUserPassword,
  userIdParams,
} from "@/server/users/service";

/** Set or reset a user's break-glass password (admin only). */
export const PUT = apiRoute(
  { access: "admin", params: userIdParams, body: setPasswordSchema },
  async (ctx) => ({
    user: await setUserPassword(
      prisma,
      { user: ctx.user, ip: ctx.ip },
      ctx.params.id,
      ctx.body.password,
    ),
  }),
);

/** Remove a password; refused when it would leave the account with no way to sign in. */
export const DELETE = apiRoute({ access: "admin", params: userIdParams }, async (ctx) => ({
  user: await removeUserPassword(
    prisma,
    authPolicy(env()),
    { user: ctx.user, ip: ctx.ip },
    ctx.params.id,
  ),
}));
