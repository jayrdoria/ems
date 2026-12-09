import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { SessionUser } from "@/server/auth/session";

const getSessionUser = vi.fn<() => Promise<SessionUser | null>>();
const rateLimit = vi.fn();

vi.mock("@/server/auth/session", () => ({ getSessionUser: () => getSessionUser() }));
vi.mock("@/lib/redis", () => ({ redis: () => ({}) }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  rateLimit: (...args: unknown[]) => rateLimit(...args),
}));

const { apiRoute } = await import("./handler");
const { ApiError } = await import("./errors");

const noParams = { params: Promise.resolve({}) };
const admin: SessionUser = { id: "a", email: "a@x.test", name: null, role: "ADMIN" };
const operator: SessionUser = { ...admin, id: "o", role: "OPERATOR" };

const req = (body?: unknown, url = "http://localhost/api/v1/thing") =>
  new NextRequest(url, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });

beforeEach(() => {
  getSessionUser.mockReset();
  rateLimit.mockReset();
  rateLimit.mockResolvedValue({
    allowed: true,
    limit: 10,
    remaining: 9,
    resetAt: Date.now() + 1000,
  });
});

describe("apiRoute", () => {
  it("403 for a cross-site mutation before any auth work", async () => {
    getSessionUser.mockResolvedValue(admin);
    const res = await apiRoute({ access: "user" }, async () => ({ ok: true }))(
      new NextRequest("http://localhost/api/v1/thing", {
        method: "POST",
        headers: { origin: "https://evil.test", "content-type": "application/json" },
        body: "{}",
      }),
      noParams,
    );
    expect(res.status).toBe(403);
    expect(getSessionUser).not.toHaveBeenCalled();
  });

  it("401 when not signed in", async () => {
    getSessionUser.mockResolvedValue(null);
    const res = await apiRoute({ access: "user" }, async () => ({ ok: true }))(req(), noParams);
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
  });

  it("403 for an operator on an admin route", async () => {
    getSessionUser.mockResolvedValue(operator);
    const res = await apiRoute({ access: "admin" }, async () => ({ ok: true }))(req(), noParams);
    expect(res.status).toBe(403);
  });

  it("200 with data and a request id for an admin", async () => {
    getSessionUser.mockResolvedValue(admin);
    const res = await apiRoute({ access: "admin" }, async (ctx) => ({ id: ctx.user.id }))(
      req(),
      noParams,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "a" });
    expect(res.headers.get("x-request-id")).toMatch(/[0-9a-f-]{36}/);
  });

  it("400 with field errors for an invalid body, never a 500", async () => {
    getSessionUser.mockResolvedValue(admin);
    const route = apiRoute(
      { access: "user", body: z.object({ email: z.string().email() }) },
      async () => ({}),
    );
    const res = await route(req({ email: "nope" }), noParams);
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("VALIDATION_FAILED");
    expect(json.error.details.fieldErrors.email).toBeDefined();
  });

  it("400 for invalid params and query", async () => {
    getSessionUser.mockResolvedValue(admin);
    const route = apiRoute(
      {
        access: "user",
        params: z.object({ id: z.string().uuid() }),
        query: z.object({ n: z.coerce.number() }),
      },
      async () => ({}),
    );
    const badParams = await route(req(undefined, "http://localhost/x?n=1"), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect(badParams.status).toBe(400);
    const badQuery = await route(req(undefined, "http://localhost/x?n=abc"), {
      params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000000" }),
    });
    expect(badQuery.status).toBe(400);
  });

  it("429 with Retry-After when the limiter denies", async () => {
    getSessionUser.mockResolvedValue(admin);
    rateLimit.mockResolvedValue({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetAt: Date.now() + 30_000,
    });
    const res = await apiRoute({ access: "user" }, async () => ({}))(req(), noParams);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("keys public routes by IP and can skip limiting", async () => {
    await apiRoute({ access: "public", rateLimit: false }, async () => ({}))(req(), noParams);
    expect(rateLimit).not.toHaveBeenCalled();
    await apiRoute(
      { access: "public", rateLimit: { name: "t", limit: 1, windowMs: 1000 } },
      async () => ({}),
    )(new NextRequest("http://localhost/x", { headers: { "x-real-ip": "203.0.113.9" } }), noParams);
    expect(rateLimit.mock.calls[0]?.[2]).toBe("ip:203.0.113.9");
  });

  it("passes ApiError status through", async () => {
    getSessionUser.mockResolvedValue(admin);
    const res = await apiRoute({ access: "user" }, async () => {
      throw new ApiError(409, "CONFLICT", "nope");
    })(req(), noParams);
    expect(res.status).toBe(409);
  });

  it("maps Prisma unique violations to 409 and missing records to 404", async () => {
    getSessionUser.mockResolvedValue(admin);
    const prismaError = (code: string) =>
      new Prisma.PrismaClientKnownRequestError("x", { code, clientVersion: "6" });
    const r409 = await apiRoute({ access: "user" }, async () => {
      throw prismaError("P2002");
    })(req(), noParams);
    const r404 = await apiRoute({ access: "user" }, async () => {
      throw prismaError("P2025");
    })(req(), noParams);
    expect(r409.status).toBe(409);
    expect(r404.status).toBe(404);
  });

  it("hides internal errors behind a generic 500", async () => {
    getSessionUser.mockResolvedValue(admin);
    const res = await apiRoute({ access: "user" }, async () => {
      throw new Error("db password is hunter2");
    })(req(), noParams);
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("at ");
  });
});

describe("redactPath", () => {
  it("hides tracking and unsubscribe tokens", async () => {
    const { redactPath } = await import("./handler");
    expect(redactPath("/api/v1/t/c/AQKJ.sig")).toBe("/api/v1/t/c/:token");
    expect(redactPath("/api/v1/t/u/AQOJ.sig")).toBe("/api/v1/t/u/:token");
    expect(redactPath("/api/v1/users/123")).toBe("/api/v1/users/123");
  });
});
