import type { CampaignStatus } from "@prisma/client";
import { conflict } from "@/server/api/errors";

/**
 * Campaign lifecycle. User actions are API calls; "start" and "complete" are taken by the
 * dispatcher.
 *
 *   DRAFT ─schedule→ SCHEDULED ─start→ SENDING ─complete→ COMPLETED
 *     │      └────→ PENDING_APPROVAL ─approve→ SCHEDULED     (operator, over the threshold)
 *     │                    └──reject→ DRAFT
 *   SCHEDULED/SENDING ─pause→ PAUSED ─resume→ SCHEDULED (not started) | SENDING (started)
 *   any non-final ─cancel→ CANCELLED
 */
export type CampaignAction =
  | "edit"
  | "delete"
  | "schedule"
  | "approve"
  | "reject"
  | "start"
  | "pause"
  | "resume"
  | "cancel"
  | "complete";

const ALLOWED: Record<CampaignAction, readonly CampaignStatus[]> = {
  edit: ["DRAFT"],
  delete: ["DRAFT"],
  schedule: ["DRAFT"],
  approve: ["PENDING_APPROVAL"],
  reject: ["PENDING_APPROVAL"],
  start: ["SCHEDULED"],
  pause: ["SCHEDULED", "SENDING"],
  resume: ["PAUSED"],
  cancel: ["DRAFT", "PENDING_APPROVAL", "SCHEDULED", "SENDING", "PAUSED"],
  complete: ["SENDING"],
};

export function canTransition(status: CampaignStatus, action: CampaignAction): boolean {
  return ALLOWED[action].includes(status);
}

export function assertTransition(status: CampaignStatus, action: CampaignAction): void {
  if (!canTransition(status, action)) {
    throw conflict(`Cannot ${action} a campaign that is ${status.toLowerCase().replace("_", " ")}`);
  }
}

/** Where "resume" goes: back to sending if it had started, otherwise back to its schedule. */
export function resumeTarget(startedAt: Date | null): CampaignStatus {
  return startedAt ? "SENDING" : "SCHEDULED";
}

export const FINAL_STATUSES: readonly CampaignStatus[] = ["COMPLETED", "CANCELLED", "FAILED"];
