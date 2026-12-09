import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { logger } from "@/lib/logger";
import { RATE_LIMITS, rateLimit, rateLimitHeaders, type RateLimitRule } from "@/lib/rate-limit";
import { redis } from "@/lib/redis";
import { getSessionUser, type SessionUser } from "@/server/auth/session";
import {
  ApiError,
  conflict,
  forbidden,
  notFound,
  tooManyRequests,
  unauthenticated,
  validationError,
  type ApiErrorBody,
} from "./errors";
import { allowedOrigins, isCrossSiteMutation } from "@/server/security/csrf";
import { dashboardIpAllowlist } from "@/server/security/ip-allowlist";
import { clientIp, DEFAULT_MAX_BODY_BYTES, queryObject, readJsonBody } from "./request";

export type Access = "public" | "user" | "admin";

type Schema = z.ZodTypeAny;
type Infer<S> = S extends Schema ? z.infer<S> : undefined;

interface RouteOptions<A extends Access, B, Q, P> {
  access: A;
  body?: B;
  query?: Q;
  params?: P;
  /** Defaults to RATE_LIMITS.api for signed-in routes. Public routes must choose explicitly. */
  rateLimit?: A extends "public" ? RateLimitRule | false : RateLimitRule | false | undefined;
  maxBodyBytes?: number;
}

export interface RouteContext<A extends Access, B, Q, P> {
  req: NextRequest;
  user: A extends "public" ? SessionUser | null : SessionUser;
  body: Infer<B>;
  query: Infer<Q>;
  params: Infer<P>;
  requestId: string;
  ip: string;
}

type NextRouteContext = { params: Promise<Record<string, string | string[]>> };

/**
 * Wraps a route handler with: request id, auth + role check (user re-read from DB),
 * rate limiting, Zod validation of params/query/body, consistent error responses,
 * and one log line per request. Handlers return data (→ 200 JSON) or a Response.
 */
export function apiRoute<
  A extends Access,
  B extends Schema | undefined = undefined,
  Q extends Schema | undefined = undefined,
  P extends Schema | undefined = undefined,
>(
  options: RouteOptions<A, B, Q, P> &
    (A extends "public" ? { rateLimit: RateLimitRule | false } : unknown),
  handler: (ctx: RouteContext<A, B, Q, P>) => Promise<unknown>,
) {
  return async (req: NextRequest, nextCtx: NextRouteContext): Promise<Response> => {
    const started = performance.now();
    const requestId = randomUUID();
    const ip = clientIp(req.headers);
    let userId: string | undefined;
    let response: Response;

    try {
      if (options.access !== "public") {
        // Dashboard API only: public endpoints serve recipients and the MTA.
        const allowlist = dashboardIpAllowlist();
        if (allowlist && !allowlist.allows(ip)) throw notFound();
        const origins = allowedOrigins([process.env.APP_URL, process.env.AUTH_URL]);
        if (isCrossSiteMutation(req.method, req.headers, origins)) {
          throw forbidden("Cross-site request refused");
        }
      }
      const user = options.access === "public" ? null : await getSessionUser();
      if (options.access !== "public" && !user) throw unauthenticated();
      if (options.access === "admin" && user?.role !== "ADMIN") throw forbidden();
      userId = user?.id;

      const rule = options.rateLimit === undefined ? RATE_LIMITS.api : options.rateLimit;
      let limitHeaders: Record<string, string> = {};
      if (rule) {
        const result = await rateLimit(redis(), rule, user ? `u:${user.id}` : `ip:${ip}`);
        limitHeaders = rateLimitHeaders(result);
        if (!result.allowed) {
          response = errorResponse(tooManyRequests(), requestId, limitHeaders);
          return response;
        }
      }

      const params = await parse(options.params, await nextCtx.params, "params");
      const query = await parse(options.query, queryObject(req.url), "query");
      const body = options.body
        ? await parse(
            options.body,
            await readJsonBody(req, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES),
            "body",
          )
        : undefined;

      const result = await handler({
        req,
        user: user as RouteContext<A, B, Q, P>["user"],
        body: body as Infer<B>,
        query: query as Infer<Q>,
        params: params as Infer<P>,
        requestId,
        ip,
      });
      response = result instanceof Response ? result : NextResponse.json(result ?? null);
      for (const [k, v] of Object.entries(limitHeaders)) response.headers.set(k, v);
    } catch (error) {
      response = errorResponse(toApiError(error, requestId), requestId);
    }

    response.headers.set("X-Request-Id", requestId);
    logger.info("api", {
      requestId,
      method: req.method,
      path: redactPath(new URL(req.url).pathname), // never the query string either
      status: response.status,
      ms: Math.round(performance.now() - started),
      userId,
    });
    return response;
  };
}

/** Tracking/unsubscribe tokens are capabilities (e.g. unsubscribe someone): keep them out of logs. */
export function redactPath(pathname: string): string {
  return pathname.replace(/^(\/api\/v1\/t\/[ocu]\/)[^/]+/, "$1:token");
}

async function parse(
  schema: Schema | undefined,
  input: unknown,
  where: "body" | "query" | "params",
): Promise<unknown> {
  if (!schema) return undefined;
  const result = await schema.safeParseAsync(input);
  if (!result.success) throw validationError(where, result.error);
  return result.data;
}

function toApiError(error: unknown, requestId: string): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") return conflict("A record with these values already exists");
    if (error.code === "P2025") return notFound();
    if (error.code === "P2003") return conflict("Related record constraint failed");
  }
  logger.error("unhandled api error", { requestId, err: error });
  return new ApiError(500, "INTERNAL", "Something went wrong");
}

function errorResponse(
  error: ApiError,
  requestId: string,
  headers: Record<string, string> = {},
): Response {
  const body: ApiErrorBody = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
      requestId,
    },
  };
  return NextResponse.json(body, { status: error.status, headers });
}

/** 201 with JSON body. */
export const created = (data: unknown) => NextResponse.json(data, { status: 201 });
/** 204, no body. */
export const noContent = () => new Response(null, { status: 204 });
