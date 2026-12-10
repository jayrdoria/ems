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
export type ImportStatus =
  "UPLOADED" | "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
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
  "UNSUBSCRIBE" | "HARD_BOUNCE" | "SOFT_BOUNCE_LIMIT" | "COMPLAINT" | "MANUAL" | "IMPORT";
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

// ───────────── Phase 12: campaigns, stats, admin ─────────────
export type CampaignStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "SCHEDULED"
  | "SENDING"
  | "PAUSED"
  | "COMPLETED"
  | "CANCELLED"
  | "FAILED";
export interface Campaign {
  id: string;
  name: string;
  brandId: string;
  templateId: string;
  listId: string;
  subject: string;
  preheader: string | null;
  status: CampaignStatus;
  scheduledAt: string | null;
  sendWindowStart: number | null;
  sendWindowEnd: number | null;
  throttlePerHour: number | null;
  trackOpens: boolean;
  trackClicks: boolean;
  totalRecipients: number;
  createdById: string | null;
  approvedById: string | null;
  approvedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  brand: { slug: string; name: string };
  list: { name: string };
}
export interface CampaignDetail extends Omit<Campaign, "brand" | "list"> {
  brand: Brand;
  template: { id: string; name: string };
  list: { id: string; name: string };
}
export type CampaignAction = "schedule" | "approve" | "reject" | "pause" | "resume" | "cancel";
export interface CampaignInput {
  name: string;
  brandId: string;
  templateId: string;
  listId: string;
  subject: string;
  preheader: string | null;
  scheduledAt: string | null;
  sendWindowStart: number | null;
  sendWindowEnd: number | null;
  throttlePerHour: number | null;
  trackOpens: boolean;
  trackClicks: boolean;
}
export interface StatTotals {
  injected: number;
  delivered: number;
  deferred: number;
  bounceHard: number;
  bounceSoft: number;
  complaints: number;
  opens: number;
  uniqueOpens: number;
  machineOpens: number;
  clicks: number;
  uniqueClicks: number;
  botClicks: number;
  unsubscribes: number;
}
export interface StatRates {
  deliveryRate: number;
  hardBounceRate: number;
  complaintRate: number;
  openRate: number;
  clickRate: number;
  unsubscribeRate: number;
}
export interface StatNotes {
  opens: string;
  clicks: string;
  uniques: string;
}
export interface Overview {
  range: { from: string; to: string };
  totals: StatTotals;
  rates: StatRates;
  series: ({ day: string } & StatTotals)[];
  computedAt: string | null;
  notes: StatNotes;
}
export interface BrandStats {
  range: { from: string; to: string };
  brands: (Brand & { totals: StatTotals | null; rates: StatRates | null })[];
  computedAt: string | null;
  notes: StatNotes;
}
export type PairStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "DISABLED";
export interface Pair {
  id: string;
  number: number;
  tenant: string;
  hostname: string;
  domain: { name: string; status: "PENDING_DNS" | "ACTIVE" | "DISABLED" };
  ip: string;
  brand: Brand | null;
  status: PairStatus;
  pausedReason: string | null;
  pausedAt: string | null;
  pauseKind: "MANUAL" | "REPUTATION" | "UNREACHABLE" | null;
  /** Last KumoProxy probe (null until the probe has run). */
  server: { ok: boolean; checkedAt: string | null; detail: string | null } | null;
  warmup: {
    planName: string | null;
    startedOn: string | null;
    day: number | null;
    capToday: number;
    usedToday: number;
    capOverride: number | null;
  };
  liveToday: {
    delivered: number;
    bounce_hard: number;
    bounce_soft: number;
    complaint: number;
    deferred: number;
  };
  lastSnapshot: { day: string; decision: "ADVANCE" | "HOLD" | "STEP_BACK" | "PAUSE" | null } | null;
  totals: StatTotals | null;
  rates: StatRates | null;
}
export interface WarmupPlan {
  id: string;
  name: string;
  isDefault: boolean;
  stages: { id: string; dayFrom: number; dayTo: number | null; dailyCap: number }[];
}
export interface KillSwitch {
  active: boolean;
  reason: string | null;
  changedAt: string | null;
  changedBy: string | null;
}
export interface Settings {
  "campaign.approval": { enabled: boolean; threshold: number };
  "testSend.allowlist": string[];
}
export interface User {
  id: string;
  email: string;
  name: string | null;
  role: "ADMIN" | "OPERATOR";
  isActive: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}
