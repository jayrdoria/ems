import { TemplateSource, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { conflict, notFound } from "@/server/api/errors";
import { audit } from "@/server/audit";
import type { SessionUser } from "@/server/auth/session";
import { extractTrackedLinks, hasUnsubscribeTag, unknownMergeTags } from "@/server/mail/compile";
import { sanitizeEmailHtml } from "@/server/mail/sanitize";
import { htmlToPlainText } from "@/server/mail/text";

/** Gmail clips messages above ~102 KB; warn before that (EMS-PLAN §11). */
export const GMAIL_CLIP_WARN_BYTES = 100 * 1024;
const MAX_HTML_BYTES = 512 * 1024;

const htmlField = z
  .string()
  .min(1, "HTML is required")
  .refine((v) => Buffer.byteLength(v) <= MAX_HTML_BYTES, "HTML must be at most 512 KB");
const textField = z.string().max(200_000);

export const templateIdParams = z.object({ id: z.string().uuid() });

export const createTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    brandId: z.string().uuid(),
    html: htmlField,
    /** Omit to generate the plain-text part from the HTML. */
    text: textField.optional(),
    source: z.nativeEnum(TemplateSource).default(TemplateSource.MAILCRAFT),
  })
  .strict();

export const updateTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    html: htmlField.optional(),
    text: textField.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const previewTemplateSchema = z
  .object({ html: htmlField, text: textField.optional() })
  .strict();

interface Actor {
  user: SessionUser;
  ip: string;
}

export interface PreparedTemplate {
  html: string;
  text: string;
  sizeBytes: number;
  trackedLinks: number;
  warnings: string[];
}

/** Sanitize, generate the text part, and explain anything the sender should know. */
export function prepareTemplate(rawHtml: string, text?: string): PreparedTemplate {
  const { html, removed } = sanitizeEmailHtml(rawHtml);
  const plain = text?.trim() ? text : htmlToPlainText(html);
  const sizeBytes = Buffer.byteLength(html);
  const warnings: string[] = [];
  if (removed.length) warnings.push(`Removed unsafe content: ${removed.join(", ")}`);
  if (sizeBytes > GMAIL_CLIP_WARN_BYTES) {
    warnings.push(
      `HTML is ${Math.round(sizeBytes / 1024)} KB; Gmail clips messages over ~102 KB (tracking pixel and footer may be cut off)`,
    );
  }
  const unknown = unknownMergeTags(html, plain);
  if (unknown.length)
    warnings.push(`Unknown merge tags will be sent as written: ${unknown.join(", ")}`);
  if (!hasUnsubscribeTag(html)) {
    warnings.push(
      "No {{unsubscribe_url}} in the HTML: a footer with an unsubscribe link will be added",
    );
  }
  return { html, text: plain, sizeBytes, trackedLinks: extractTrackedLinks(html).length, warnings };
}

export async function listTemplates(db: PrismaClient, brandId?: string) {
  return db.template.findMany({
    where: brandId ? { brandId } : {},
    orderBy: { updatedAt: "desc" },
    take: 500,
    select: {
      id: true,
      name: true,
      brandId: true,
      source: true,
      sizeBytes: true,
      createdAt: true,
      updatedAt: true,
      brand: { select: { slug: true, name: true } },
    },
  });
}

export async function getTemplate(db: PrismaClient, id: string) {
  const template = await db.template.findUnique({ where: { id }, include: { brand: true } });
  if (!template) throw notFound("Template");
  return { ...template, warnings: prepareTemplate(template.html, template.text).warnings };
}

export async function createTemplate(
  db: PrismaClient,
  actor: Actor,
  input: z.infer<typeof createTemplateSchema>,
) {
  const brand = await db.brand.findUnique({ where: { id: input.brandId }, select: { id: true } });
  if (!brand) throw notFound("Brand");
  const prepared = prepareTemplate(input.html, input.text);
  const template = await db.template.create({
    data: {
      name: input.name,
      brandId: input.brandId,
      source: input.source,
      html: prepared.html,
      text: prepared.text,
      sizeBytes: prepared.sizeBytes,
      createdById: actor.user.id,
    },
  });
  await audit(db, {
    actorId: actor.user.id,
    action: "template.create",
    entityType: "template",
    entityId: template.id,
    metadata: { name: template.name, sizeBytes: template.sizeBytes },
    ip: actor.ip,
  });
  return { template, warnings: prepared.warnings };
}

/**
 * Templates already used by a non-draft campaign are frozen: the sent content must stay
 * reproducible. Copy the template instead.
 */
export async function updateTemplate(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: z.infer<typeof updateTemplateSchema>,
) {
  const existing = await db.template.findUnique({ where: { id } });
  if (!existing) throw notFound("Template");
  const used = await db.campaign.count({ where: { templateId: id, status: { not: "DRAFT" } } });
  if (used > 0 && (input.html !== undefined || input.text !== undefined)) {
    throw conflict(
      "This template has been used by a campaign; create a copy to change its content",
    );
  }
  const prepared =
    input.html !== undefined || input.text !== undefined
      ? prepareTemplate(
          input.html ?? existing.html,
          input.text ?? (input.html ? undefined : existing.text),
        )
      : null;
  const template = await db.template.update({
    where: { id },
    data: {
      ...(input.name ? { name: input.name } : {}),
      ...(prepared
        ? { html: prepared.html, text: prepared.text, sizeBytes: prepared.sizeBytes }
        : {}),
    },
  });
  await audit(db, {
    actorId: actor.user.id,
    action: "template.update",
    entityType: "template",
    entityId: id,
    metadata: { fields: Object.keys(input) },
    ip: actor.ip,
  });
  return {
    template,
    warnings: prepared?.warnings ?? prepareTemplate(template.html, template.text).warnings,
  };
}

export async function deleteTemplate(db: PrismaClient, actor: Actor, id: string): Promise<void> {
  if ((await db.campaign.count({ where: { templateId: id } })) > 0) {
    throw conflict("This template is used by a campaign and cannot be deleted");
  }
  await db.template.delete({ where: { id } });
  await audit(db, {
    actorId: actor.user.id,
    action: "template.delete",
    entityType: "template",
    entityId: id,
    ip: actor.ip,
  });
}
