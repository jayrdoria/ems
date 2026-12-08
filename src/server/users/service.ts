import { Role, type Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { badRequest, conflict, notFound } from "@/server/api/errors";
import { audit } from "@/server/audit";
import { hashPassword, passwordSchema } from "@/server/auth/password";
import { accountSignInError, type AuthPolicy } from "@/server/auth/policy";
import type { SessionUser } from "@/server/auth/session";

export const userIdParams = z.object({ id: z.string().uuid() });

export const inviteUserSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  name: z.string().trim().min(1).max(120).optional(),
  role: z.nativeEnum(Role).default(Role.OPERATOR),
  password: passwordSchema.optional(),
});

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).nullable().optional(),
    role: z.nativeEnum(Role).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const setPasswordSchema = z.object({ password: passwordSchema }).strict();

const userSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  passwordHash: true,
  lastLoginAt: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

type UserRow = Prisma.UserGetPayload<{ select: typeof userSelect }>;

export interface UserDto {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  isActive: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

/** Never returns the password hash. */
export function toUserDto(u: UserRow): UserDto {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    isActive: u.isActive,
    hasPassword: u.passwordHash !== null,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
  };
}

interface Actor {
  user: SessionUser;
  ip: string;
}

export async function listUsers(db: PrismaClient): Promise<UserDto[]> {
  const users = await db.user.findMany({
    select: userSelect,
    orderBy: { email: "asc" },
    take: 1000,
  });
  return users.map(toUserDto);
}

export async function inviteUser(
  db: PrismaClient,
  policy: AuthPolicy,
  actor: Actor,
  input: z.infer<typeof inviteUserSchema>,
): Promise<UserDto> {
  const signInProblem = accountSignInError(policy, input.email, Boolean(input.password));
  if (signInProblem) throw badRequest(signInProblem);
  const passwordHash = input.password ? await hashPassword(input.password) : null;

  return db.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: { email: input.email, name: input.name ?? null, role: input.role, passwordHash },
      select: userSelect,
    });
    await audit(tx, {
      actorId: actor.user.id,
      action: "user.invite",
      entityType: "user",
      entityId: created.id,
      metadata: { email: created.email, role: created.role, withPassword: Boolean(passwordHash) },
      ip: actor.ip,
    });
    return toUserDto(created);
  });
}

export async function updateUser(
  db: PrismaClient,
  actor: Actor,
  id: string,
  patch: z.infer<typeof updateUserSchema>,
): Promise<UserDto> {
  return db.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id }, select: userSelect });
    if (!target) throw notFound("User");

    const losesAdmin =
      target.role === Role.ADMIN &&
      target.isActive &&
      ((patch.role !== undefined && patch.role !== Role.ADMIN) || patch.isActive === false);

    if (id === actor.user.id && losesAdmin) {
      throw badRequest("You cannot remove your own admin role or disable yourself");
    }
    if (losesAdmin) {
      const otherAdmins = await tx.user.count({
        where: { role: Role.ADMIN, isActive: true, id: { not: id } },
      });
      if (otherAdmins === 0) throw conflict("At least one active admin is required");
    }

    const updated = await tx.user.update({ where: { id }, data: patch, select: userSelect });
    await audit(tx, {
      actorId: actor.user.id,
      action: "user.update",
      entityType: "user",
      entityId: id,
      metadata: { changes: patch },
      ip: actor.ip,
    });
    return toUserDto(updated);
  });
}

export async function setUserPassword(
  db: PrismaClient,
  actor: Actor,
  id: string,
  password: string,
): Promise<UserDto> {
  const passwordHash = await hashPassword(password);
  return db.$transaction(async (tx) => {
    // Unknown id → Prisma P2025 → 404 via apiRoute.
    const updated = await tx.user.update({
      where: { id },
      data: { passwordHash },
      select: userSelect,
    });
    await audit(tx, {
      actorId: actor.user.id,
      action: "user.password_set",
      entityType: "user",
      entityId: id,
      ip: actor.ip,
    });
    return toUserDto(updated);
  });
}

export async function removeUserPassword(
  db: PrismaClient,
  policy: AuthPolicy,
  actor: Actor,
  id: string,
): Promise<UserDto> {
  return db.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id }, select: userSelect });
    if (!target) throw notFound("User");
    const problem = accountSignInError(policy, target.email, false);
    if (problem) throw badRequest(`Cannot remove the password: ${problem}`);
    const updated = await tx.user.update({
      where: { id },
      data: { passwordHash: null },
      select: userSelect,
    });
    await audit(tx, {
      actorId: actor.user.id,
      action: "user.password_removed",
      entityType: "user",
      entityId: id,
      ip: actor.ip,
    });
    return toUserDto(updated);
  });
}
