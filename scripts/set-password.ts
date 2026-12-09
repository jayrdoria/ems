/**
 * Break-glass: set a user's password from the server shell. The password is read from
 * stdin so it never appears in shell history or the process list.
 *
 *   printf '%s' "$PW" | pnpm user:password --email admin@company.com
 *   printf '%s' "$PW" | pnpm user:password --email new@company.com --create --role ADMIN
 */
import { cliArgs } from "@/lib/cli-args";
import { Role } from "@prisma/client";
import { parseArgs } from "node:util";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { hashPassword, passwordSchema } from "@/server/auth/password";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: {
      email: { type: "string" },
      create: { type: "boolean", default: false },
      role: { type: "string", default: Role.OPERATOR },
    },
  });
  const email = z.string().trim().toLowerCase().email().parse(values.email);
  const role = z.nativeEnum(Role).parse(values.role);
  if (process.stdin.isTTY) throw new Error("Pipe the password on stdin (see usage in this file)");
  const password = passwordSchema.parse(await readStdin());
  const passwordHash = await hashPassword(password);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (!existing && !values.create) throw new Error(`No user ${email}; pass --create to add one`);

  const user = existing
    ? await prisma.user.update({ where: { email }, data: { passwordHash } })
    : await prisma.user.create({ data: { email, role, passwordHash } });
  await audit(prisma, {
    action: existing ? "user.password_set" : "user.create",
    entityType: "user",
    entityId: user.id,
    metadata: { source: "cli", role: user.role },
  });
  console.info(`${existing ? "updated" : "created"} ${user.email} (${user.role})`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
