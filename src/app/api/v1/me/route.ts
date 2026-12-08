import { apiRoute } from "@/server/api/handler";

/** The signed-in user (any role). */
export const GET = apiRoute({ access: "user" }, async (ctx) => ({ user: ctx.user }));
