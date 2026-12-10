import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { apiRoute } from "@/server/api/handler";

/**
 * Liveness for the deploy health check and the external uptime monitor: database and Redis
 * answer. Public, no details (which part failed is only logged), rate limited per IP.
 */
export const GET = apiRoute(
  { access: "public", rateLimit: { name: "health", limit: 120, windowMs: 60_000 } },
  async () => {
    const checks = await Promise.allSettled([prisma.$queryRaw`SELECT 1`, redis().ping()]);
    const ok = checks.every((c) => c.status === "fulfilled");
    return NextResponse.json(
      { status: ok ? "ok" : "unavailable" },
      { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
    );
  },
);
