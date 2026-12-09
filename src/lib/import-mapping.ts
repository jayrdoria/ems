import type { ContactField } from "@/server/import/normalize";

export type Mapping = Partial<Record<ContactField, string>>;

/** Every mappable contact field, in display order (typed so a new field can't be forgotten). */
export const FIELD_INFO: Record<ContactField, { label: string; hint: string }> = {
  email: { label: "Email", hint: "Required. Lowercased; invalid addresses are rejected." },
  first_name: { label: "First name", hint: "Used by {{first_name}} in templates." },
  last_name: { label: "Last name", hint: "Used by {{last_name}} in templates." },
  country: { label: "Country", hint: "Two-letter code, e.g. GB." },
  brand: { label: "Brand", hint: "Brand slug; several separated by commas." },
  source: { label: "Source", hint: "Where the address came from." },
  consent_date: { label: "Consent date", hint: "When the person opted in (ISO date)." },
  consent_source: { label: "Consent source", hint: "How the person opted in." },
};

export const MAPPABLE_FIELDS = Object.keys(FIELD_INFO) as ContactField[];

/** Problems that block starting the import (the server checks the same rules). */
export function mappingProblems(mapping: Mapping, columns: readonly string[]): string[] {
  const problems: string[] = [];
  if (!mapping.email) problems.push("Choose the column that holds the email address.");
  const used = Object.values(mapping).filter((c): c is string => Boolean(c));
  const missing = used.filter((c) => !columns.includes(c));
  if (missing.length) problems.push(`Unknown column(s): ${missing.join(", ")}.`);
  const dupes = used.filter((c, i) => used.indexOf(c) !== i);
  if (dupes.length) {
    problems.push(`A column can only be mapped once: ${[...new Set(dupes)].join(", ")}.`);
  }
  return problems;
}

/** The field a column is mapped to, if any (used to disable taken columns in other selects). */
export function fieldForColumn(mapping: Mapping, column: string): ContactField | undefined {
  return MAPPABLE_FIELDS.find((f) => mapping[f] === column);
}
