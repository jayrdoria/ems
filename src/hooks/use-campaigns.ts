"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import type { CampaignChecklist } from "@/server/campaigns/checklist";
import type { CampaignSummary } from "@/server/stats/campaign-summary";
import { refresh } from "./query-utils";
import type {
  Campaign,
  CampaignAction,
  CampaignDetail,
  CampaignInput,
  CampaignStatus,
} from "./types";

export const campaignKeys = {
  all: ["campaigns"] as const,
  one: (id: string) => ["campaign", id] as const,
  summary: (id: string) => ["campaign-summary", id] as const,
  checklist: (id: string) => ["campaign-checklist", id] as const,
};

/** Statuses where numbers move: poll while in one of them. */
export const LIVE_STATUSES: readonly CampaignStatus[] = ["SCHEDULED", "SENDING", "PAUSED"];

/** Delivery, bounce and complaint reports keep arriving for a while after a campaign completes. */
const SETTLE_MS = 15 * 60_000;

/** Numbers still move: sending, or completed less than 15 minutes ago. */
export function isSettling(c: { status: CampaignStatus; completedAt: string | null }): boolean {
  if (LIVE_STATUSES.includes(c.status)) return true;
  return (
    c.status === "COMPLETED" &&
    c.completedAt !== null &&
    Date.now() - Date.parse(c.completedAt) < SETTLE_MS
  );
}

export const useCampaigns = () =>
  useQuery({
    queryKey: campaignKeys.all,
    queryFn: () => api<{ campaigns: Campaign[] }>("/api/v1/campaigns").then((r) => r.campaigns),
    refetchInterval: (q) =>
      q.state.data?.some((c) => c.status === "SENDING" || c.status === "SCHEDULED") ? 5_000 : false,
  });

export const useCampaign = (id: string) =>
  useQuery({
    queryKey: campaignKeys.one(id),
    queryFn: () =>
      api<{ campaign: CampaignDetail; estimatedRecipients: number | null }>(
        `/api/v1/campaigns/${id}`,
      ),
    refetchInterval: (q) => (q.state.data && isSettling(q.state.data.campaign) ? 3_000 : false),
  });

export const useCampaignSummary = (id: string, live: boolean) =>
  useQuery({
    queryKey: campaignKeys.summary(id),
    queryFn: () =>
      api<{ summary: CampaignSummary }>(`/api/v1/campaigns/${id}/summary`).then((r) => r.summary),
    refetchInterval: live ? 3_000 : false,
  });

export const useCampaignChecklist = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: campaignKeys.checklist(id),
    enabled,
    queryFn: () =>
      api<{ checklist: CampaignChecklist }>(`/api/v1/campaigns/${id}/checklist`).then(
        (r) => r.checklist,
      ),
  });

export function useCreateCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CampaignInput) =>
      api<{ campaign: Campaign }>("/api/v1/campaigns", { method: "POST", json: input }).then(
        (r) => r.campaign,
      ),
    onSuccess: () => refresh(qc, campaignKeys.all),
  });
}

export function useUpdateCampaign(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<CampaignInput>) =>
      api<{ campaign: Campaign }>(`/api/v1/campaigns/${id}`, { method: "PATCH", json: patch }),
    onSuccess: () =>
      refresh(qc, campaignKeys.all, campaignKeys.one(id), campaignKeys.checklist(id)),
  });
}

export function useDeleteCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/v1/campaigns/${id}`, { method: "DELETE" }),
    onSuccess: () => refresh(qc, campaignKeys.all),
  });
}

export function useCampaignAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: CampaignAction }) =>
      api<{ campaign: Campaign }>(`/api/v1/campaigns/${id}/${action}`, { method: "POST" }).then(
        (r) => r.campaign,
      ),
    onSuccess: (c) =>
      refresh(qc, campaignKeys.all, campaignKeys.one(c.id), campaignKeys.summary(c.id)),
  });
}

export const useCampaignTestSend = (id: string) =>
  useMutation({
    mutationFn: (input: { emails: string[]; firstName?: string }) =>
      api<{ sent: number; pair: number }>(`/api/v1/campaigns/${id}/test-send`, {
        method: "POST",
        json: input,
      }),
  });
