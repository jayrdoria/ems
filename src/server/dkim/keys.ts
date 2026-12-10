import type { PrismaClient } from "@prisma/client";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { chown, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { audit } from "@/server/audit";

/**
 * DKIM signing keys per sending domain (ADR-0008: they live only on the app server, in the
 * volume KumoMTA reads). Keys are never overwritten here; rotation is the DKIM runbook.
 */

export const DKIM_BITS = 2048;

/** The DNS `p=` value: base64 DER SubjectPublicKeyInfo. */
export function publicKeyFromPrivate(privatePem: string): string {
  return createPublicKey(privatePem).export({ type: "spki", format: "der" }).toString("base64");
}

export function generateDkimKey(): { privatePem: string; publicKey: string } {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: DKIM_BITS });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return { privatePem, publicKey: publicKeyFromPrivate(privatePem) };
}

export const keyPath = (dir: string, domain: string) => join(dir, `${domain}.key`);

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export interface DkimRow {
  domain: string;
  action: "generate" | "store-public" | "unchanged" | "mismatch";
  detail: string;
}

/**
 * Plans (and with `apply`, performs) key generation for every registered domain:
 * no key file → generate; key file but no/different public key in the DB → store the file's
 * public key (the file is what KumoMTA signs with). A DB key that differs from the file is
 * reported as "mismatch" and only fixed with `apply` (DNS must then be updated).
 */
export async function syncDkimKeys(
  db: PrismaClient,
  opts: {
    dir: string;
    domain?: string;
    apply: boolean;
    /** Owner for new key files (KumoMTA's kumod user); only used when running as root. */
    owner?: { uid: number; gid: number };
  },
): Promise<DkimRow[]> {
  const domains = await db.sendingDomain.findMany({
    where: opts.domain ? { name: opts.domain } : { pair: { isNot: null } },
    orderBy: { name: "asc" },
  });
  if (opts.domain && domains.length === 0)
    throw new Error(`Domain ${opts.domain} is not registered`);

  const rows: DkimRow[] = [];
  for (const d of domains) {
    const path = keyPath(opts.dir, d.name);
    const existing = await readIfExists(path);
    if (!existing) {
      rows.push({
        domain: d.name,
        action: "generate",
        detail: `new ${DKIM_BITS}-bit key → ${path}`,
      });
      if (opts.apply) {
        const key = generateDkimKey();
        await writeFile(path, key.privatePem, { mode: 0o600, flag: "wx" }); // wx: never overwrite
        if (opts.owner && process.getuid?.() === 0)
          await chown(path, opts.owner.uid, opts.owner.gid);
        await db.sendingDomain.update({
          where: { id: d.id },
          data: { dkimPublicKey: key.publicKey },
        });
        await audit(db, {
          action: "dkim.generate",
          entityType: "sending_domain",
          entityId: d.id,
          metadata: { source: "cli", domain: d.name, selector: d.dkimSelector, bits: DKIM_BITS },
        });
      }
      continue;
    }
    const publicKey = publicKeyFromPrivate(existing);
    if (d.dkimPublicKey === publicKey) {
      rows.push({
        domain: d.name,
        action: "unchanged",
        detail: `key file matches (selector ${d.dkimSelector})`,
      });
      continue;
    }
    const action = d.dkimPublicKey ? "mismatch" : "store-public";
    rows.push({
      domain: d.name,
      action,
      detail:
        action === "mismatch"
          ? "the DB public key differs from the key file: the file wins, update DNS afterwards"
          : "key file exists, storing its public key",
    });
    if (opts.apply) {
      await db.sendingDomain.update({ where: { id: d.id }, data: { dkimPublicKey: publicKey } });
      await audit(db, {
        action: "dkim.store_public",
        entityType: "sending_domain",
        entityId: d.id,
        metadata: { source: "cli", domain: d.name, replacedDifferentKey: action === "mismatch" },
      });
    }
  }
  return rows;
}
