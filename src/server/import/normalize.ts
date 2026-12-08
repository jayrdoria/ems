import { z } from "zod";

/** Contact fields a CSV column can be mapped to (EMS-PLAN §10). */
export const CONTACT_FIELDS = [
  "email",
  "first_name",
  "last_name",
  "country",
  "brand",
  "source",
  "consent_date",
  "consent_source",
] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

/** contact field → CSV header. `email` is required; each CSV column maps to at most one field. */
export const mappingSchema = z
  .record(z.enum(CONTACT_FIELDS), z.string().trim().min(1).max(200))
  .refine((m) => Boolean(m.email), { message: "The email column must be mapped", path: ["email"] })
  .refine((m) => new Set(Object.values(m)).size === Object.values(m).length, {
    message: "A CSV column can only be mapped once",
  });
export type ColumnMapping = z.infer<typeof mappingSchema>;

export const importOptionsSchema = z
  .object({
    rejectRoleAccounts: z.boolean().default(false),
    defaultBrand: z.string().trim().toLowerCase().max(50).optional(),
    defaultSource: z.string().trim().max(200).optional(),
  })
  .strict();
export type ImportOptions = z.infer<typeof importOptionsSchema>;

/** Shared mailboxes rarely belong to a consenting person; optional rejection (EMS-PLAN §10). */
const ROLE_LOCAL_PARTS = new Set([
  "abuse",
  "admin",
  "administrator",
  "billing",
  "careers",
  "contact",
  "hello",
  "help",
  "hostmaster",
  "info",
  "jobs",
  "marketing",
  "no-reply",
  "noreply",
  "office",
  "postmaster",
  "sales",
  "security",
  "support",
  "team",
  "webmaster",
]);

const emailSchema = z.string().email().max(254);
const COUNTRY = /^[A-Za-z]{2}$/;
// Control characters (incl. NUL) are stripped from free-text fields.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export interface NormalizedContact {
  email: string;
  firstName: string | null;
  lastName: string | null;
  country: string | null;
  brand: string | null;
  source: string | null;
  consentSource: string | null;
  /** ISO 8601 */
  consentAt: string | null;
}

export type RowResult =
  { ok: true; contact: NormalizedContact } | { ok: false; reason: string; email: string | null };

function text(value: string | undefined, max: number): string | null {
  const cleaned = value?.replace(CONTROL_CHARS, "").trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

export function normalizeEmail(value: string | undefined): string | null {
  const email = value?.trim().toLowerCase();
  if (!email || /[\s,;<>]/.test(email)) return null;
  return emailSchema.safeParse(email).success ? email : null;
}

export function isRoleAccount(email: string): boolean {
  return ROLE_LOCAL_PARTS.has(email.split("@")[0] ?? "");
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/;
const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/;

/**
 * ISO date or datetime. A datetime without a zone is read as UTC (never server-local time).
 * Rejects impossible dates (2026-02-30) and dates more than a day in the future.
 */
export function parseConsentDate(value: string, now = new Date()): Date | null {
  const dateOnly = DATE_ONLY.test(value);
  if (!dateOnly && !DATE_TIME.test(value)) return null;
  const iso = dateOnly
    ? `${value}T00:00:00Z`
    : `${value.replace(" ", "T")}${HAS_ZONE.test(value) ? "" : "Z"}`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  if (date.toISOString().slice(0, 10) !== value.slice(0, 10) && !HAS_ZONE.test(value)) return null;
  if (date.getTime() > now.getTime() + 86_400_000) return null;
  return date;
}

export function normalizeRow(
  record: Record<string, string | undefined>,
  mapping: ColumnMapping,
  options: ImportOptions,
  knownBrands: ReadonlySet<string>,
  now = new Date(),
): RowResult {
  const field = (name: ContactField) => {
    const column = mapping[name];
    return column === undefined ? undefined : record[column];
  };

  const rawEmail = field("email")?.trim() ?? "";
  const email = normalizeEmail(rawEmail);
  if (!email) {
    return {
      ok: false,
      reason: rawEmail ? "Invalid email address" : "Missing email",
      email: rawEmail || null,
    };
  }
  if (options.rejectRoleAccounts && isRoleAccount(email)) {
    return { ok: false, reason: "Role account (shared mailbox)", email };
  }

  const brandValue = field("brand")?.trim().toLowerCase() || options.defaultBrand || null;
  if (brandValue && !knownBrands.has(brandValue)) {
    return { ok: false, reason: `Unknown brand "${brandValue.slice(0, 50)}"`, email };
  }

  let consentAt: string | null = null;
  const consentRaw = field("consent_date")?.trim();
  if (consentRaw) {
    const parsed = parseConsentDate(consentRaw, now);
    if (!parsed) return { ok: false, reason: "Invalid consent_date (expected ISO date)", email };
    consentAt = parsed.toISOString();
  }

  const country = field("country")?.trim();
  return {
    ok: true,
    contact: {
      email,
      firstName: text(field("first_name"), 100),
      lastName: text(field("last_name"), 100),
      country: country && COUNTRY.test(country) ? country.toUpperCase() : null,
      brand: brandValue,
      source: text(field("source"), 200) ?? options.defaultSource ?? null,
      consentSource: text(field("consent_source"), 200),
      consentAt,
    },
  };
}

/** Suggests a mapping from header names (case/space/underscore-insensitive). */
export function suggestMapping(headers: readonly string[]): Partial<Record<ContactField, string>> {
  const key = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");
  const aliases: Record<ContactField, string[]> = {
    email: ["email", "emailaddress", "mail", "e-mail"],
    first_name: ["firstname", "first", "givenname", "fname"],
    last_name: ["lastname", "last", "surname", "familyname", "lname"],
    country: ["country", "countrycode"],
    brand: ["brand"],
    source: ["source", "leadsource"],
    consent_date: ["consentdate", "optindate", "consentat"],
    consent_source: ["consentsource", "optinsource"],
  };
  const result: Partial<Record<ContactField, string>> = {};
  for (const fieldName of CONTACT_FIELDS) {
    const match = headers.find((h) => aliases[fieldName].map(key).includes(key(h)));
    if (match && !Object.values(result).includes(match)) result[fieldName] = match;
  }
  return result;
}
