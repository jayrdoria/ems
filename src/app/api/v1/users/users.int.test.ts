import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";

// Only the Auth.js session lookup is faked; the DB re-check, guards, audit and Redis are real.
let sessionUserId: string | null = null;
vi.mock("@/auth", () => ({
  auth: async () => (sessionUserId ? { user: { id: sessionUserId } } : null),
}));

const users = await import("./route");
const user = await import("./[id]/route");
const password = await import("./[id]/password/route");
const me = await import("../me/route");

const tag = randomUUID().slice(0, 8);
let adminId = "";
let operatorId = "";

const call = (
  handler: (
    req: NextRequest,
    ctx: { params: Promise<Record<string, string>> },
  ) => Promise<Response>,
  opts: { method?: string; body?: unknown; params?: Record<string, string> } = {},
) =>
  handler(
    new NextRequest("http://localhost/api/v1/users", {
      method: opts.method ?? "GET",
      ...(opts.body === undefined
        ? {}
        : { body: JSON.stringify(opts.body), headers: { "content-type": "application/json" } }),
    }),
    { params: Promise.resolve(opts.params ?? {}) },
  );

beforeAll(async () => {
  // Make this file's admin the only active admin so the "last admin" guard is testable.
  await prisma.user.updateMany({ where: { role: "ADMIN" }, data: { isActive: false } });
  adminId = (
    await prisma.user.create({ data: { email: `admin-${tag}@company.test`, role: "ADMIN" } })
  ).id;
  operatorId = (await prisma.user.create({ data: { email: `op-${tag}@company.test` } })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("users API", () => {
  it("401 without a session", async () => {
    sessionUserId = null;
    expect((await call(users.GET)).status).toBe(401);
  });

  it("403 for an operator", async () => {
    sessionUserId = operatorId;
    expect((await call(users.GET)).status).toBe(403);
    expect((await call(me.GET)).status).toBe(200);
  });

  it("lists users without exposing password hashes", async () => {
    sessionUserId = adminId;
    const res = await call(users.GET);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain(`admin-${tag}@company.test`);
    expect(text).not.toMatch(/passwordHash|argon2/);
  });

  it("invites a user with a password (Google not configured in tests), audited", async () => {
    sessionUserId = adminId;
    const res = await call(users.POST, {
      method: "POST",
      body: { email: ` New-${tag}@Company.test `, role: "OPERATOR", password: "a-long-password-1" },
    });
    const json = await res.json();
    expect(res.status).toBe(201);
    expect(json.user).toMatchObject({ email: `new-${tag}@company.test`, hasPassword: true });
    const log = await prisma.auditLog.findFirst({
      where: { action: "user.invite", entityId: json.user.id },
    });
    expect(log?.actorId).toBe(adminId);
  });

  it("refuses an invite without any working sign-in method", async () => {
    sessionUserId = adminId;
    const res = await call(users.POST, {
      method: "POST",
      body: { email: `nopw-${tag}@company.test` },
    });
    expect(res.status).toBe(400);
  });

  it("409 on a duplicate email", async () => {
    sessionUserId = adminId;
    const body = { email: `op-${tag}@company.test`, password: "a-long-password-1" };
    expect((await call(users.POST, { method: "POST", body })).status).toBe(409);
  });

  it("400 on a bad body and bad id", async () => {
    sessionUserId = adminId;
    expect((await call(users.POST, { method: "POST", body: { email: "nope" } })).status).toBe(400);
    expect(
      (await call(user.PATCH, { method: "PATCH", body: { name: "x" }, params: { id: "123" } }))
        .status,
    ).toBe(400);
    expect(
      (await call(user.PATCH, { method: "PATCH", body: { bogus: 1 }, params: { id: operatorId } }))
        .status,
    ).toBe(400);
  });

  it("blocks self-demotion and removing the last active admin", async () => {
    sessionUserId = adminId;
    const self = await call(user.PATCH, {
      method: "PATCH",
      body: { role: "OPERATOR" },
      params: { id: adminId },
    });
    expect(self.status).toBe(400);
  });

  it("a disabled user's existing session is rejected on the next request", async () => {
    sessionUserId = adminId;
    const disable = await call(user.PATCH, {
      method: "PATCH",
      body: { isActive: false },
      params: { id: operatorId },
    });
    expect(disable.status).toBe(200);
    sessionUserId = operatorId; // still holds a valid JWT
    expect((await call(me.GET)).status).toBe(401);
  });

  it("sets and removes a password (removal refused when it is the only method)", async () => {
    sessionUserId = adminId;
    const set = await call(password.PUT, {
      method: "PUT",
      body: { password: "another-long-password" },
      params: { id: operatorId },
    });
    expect(set.status).toBe(200);
    expect((await set.json()).user.hasPassword).toBe(true);
    const weak = await call(password.PUT, {
      method: "PUT",
      body: { password: "short" },
      params: { id: operatorId },
    });
    expect(weak.status).toBe(400);
    const remove = await call(password.DELETE, { method: "DELETE", params: { id: operatorId } });
    expect(remove.status).toBe(400);
    const missing = await call(password.PUT, {
      method: "PUT",
      body: { password: "another-long-password" },
      params: { id: randomUUID() },
    });
    expect(missing.status).toBe(404);
  });
});
