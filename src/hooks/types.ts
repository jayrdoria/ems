/** Shapes returned by /api/v1 (JSON: dates are ISO strings). */
export interface Brand {
  id: string;
  slug: string;
  name: string;
}
export interface ContactList {
  id: string;
  name: string;
  description: string | null;
  brandId: string | null;
  brand: Brand | null;
  memberCount: number;
  createdAt: string;
}
export interface Contact {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  country: string | null;
  brandSlugs: string[];
  status: "ACTIVE" | "INVALID";
  source: string | null;
  consentAt: string | null;
  createdAt: string;
  suppressed: boolean;
}
export type ImportStatus = "UPLOADED" | "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
export interface ImportJob {
  id: string;
  listId: string;
  fileName: string;
  fileSize: number;
  status: ImportStatus;
  processedRows: number;
  totalRows: number;
  imported: number;
  duplicates: number;
  invalid: number;
  suppressed: number;
  progress: number;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}
export interface TemplateSummary {
  id: string;
  name: string;
  brandId: string;
  source: "MAILCRAFT" | "MANUAL";
  sizeBytes: number;
  updatedAt: string;
  brand: { slug: string; name: string };
}
export interface Template extends TemplateSummary {
  html: string;
  text: string;
  warnings: string[];
}
export interface PreparedTemplate {
  html: string;
  text: string;
  sizeBytes: number;
  trackedLinks: number;
  warnings: string[];
}
export type SuppressionReason =
  | "UNSUBSCRIBE"
  | "HARD_BOUNCE"
  | "SOFT_BOUNCE_LIMIT"
  | "COMPLAINT"
  | "MANUAL"
  | "IMPORT";
export interface Suppression {
  email: string;
  reason: SuppressionReason;
  source: string | null;
  createdAt: string;
}
export interface Me {
  id: string;
  email: string;
  name: string | null;
  role: "ADMIN" | "OPERATOR";
}
