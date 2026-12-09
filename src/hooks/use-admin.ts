"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import type { AuditEntryDto } from "@/server/audit-log/service";
import { refresh } from "./query-utils";
import type { BrandStats, KillSwitch, Overview, Pair, Settings, User, WarmupPlan } from "./types";

export const adminKeys = {
  killSwitch: ["kill-switch"] as const,
  settings: ["settings"] as const,
  users: ["users"] as const,
  pairs: ["pairs"] as const,
  plans: ["warmup-plans"] as const,
  audit: (filters: AuditFilters) => ["audit", filters] as const,
  overview: (from: string, to: string) => ["stats", "overview", from, to] as const,
  brandStats: (from: string, to: string) => ["stats", "brands", from, to] as const,
};

// ── Stats (any user) ──
const range = (from: string, to: string) => new URLSearchParams({ from, to }).toString();

export const useOverview = (from: string, to: string) =>
  useQuery({
    queryKey: adminKeys.overview(from, to),
    queryFn: () => api<Overview>(`/api/v1/stats/overview?${range(from, to)}`),
    refetchInterval: 60_000,
  });

export const useBrandStats = (from: string, to: string) =>
  useQuery({
    queryKey: adminKeys.brandStats(from, to),
    queryFn: () => api<BrandStats>(`/api/v1/stats/brands?${range(from, to)}`),
    refetchInterval: 60_000,
  });

export const usePairs = () =>
  useQuery({
    queryKey: adminKeys.pairs,
    queryFn: () => api<{ pairs: Pair[] }>("/api/v1/pairs").then((r) => r.pairs),
    refetchInterval: 30_000,
  });

export const useKillSwitch = () =>
  useQuery({
    queryKey: adminKeys.killSwitch,
    queryFn: () => api<{ killSwitch: KillSwitch }>("/api/v1/kill-switch").then((r) => r.killSwitch),
    refetchInterval: 30_000,
  });

// ── Admin ──
export function useSetKillSwitch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { active: boolean; reason?: string }) =>
      api<{ killSwitch: KillSwitch }>("/api/v1/kill-switch", { method: "PUT", json: input }),
    onSuccess: () => refresh(qc, adminKeys.killSwitch),
  });
}

export const useSettings = () =>
  useQuery({
    queryKey: adminKeys.settings,
    queryFn: () => api<{ settings: Settings }>("/api/v1/settings").then((r) => r.settings),
  });

type SettingInput = { [K in keyof Settings]: { key: K; value: Settings[K] } }[keyof Settings];

export function useSetSetting() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SettingInput) => api("/api/v1/settings", { method: "PUT", json: input }),
    onSuccess: () => refresh(qc, adminKeys.settings, ["test-send-allowlist"]),
  });
}

export const useUsers = () =>
  useQuery({
    queryKey: adminKeys.users,
    queryFn: () => api<{ users: User[] }>("/api/v1/users").then((r) => r.users),
  });

export function useInviteUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; name?: string; role: User["role"]; password?: string }) =>
      api<{ user: User }>("/api/v1/users", { method: "POST", json: input }),
    onSuccess: () => refresh(qc, adminKeys.users),
  });
}

export function useUpdateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...patch
    }: {
      id: string;
      role?: User["role"];
      isActive?: boolean;
      name?: string | null;
    }) => api<{ user: User }>(`/api/v1/users/${id}`, { method: "PATCH", json: patch }),
    onSuccess: () => refresh(qc, adminKeys.users),
  });
}

export function useUserPassword() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, password }: { id: string; password: string | null }) =>
      password === null
        ? api<{ user: User }>(`/api/v1/users/${id}/password`, { method: "DELETE" })
        : api<{ user: User }>(`/api/v1/users/${id}/password`, {
            method: "PUT",
            json: { password },
          }),
    onSuccess: () => refresh(qc, adminKeys.users),
  });
}

export function usePairAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      action,
      reason,
    }: {
      id: string;
      action: "activate" | "pause" | "resume" | "disable";
      reason?: string;
    }) => api(`/api/v1/pairs/${id}/${action}`, { method: "POST", json: reason ? { reason } : {} }),
    onSuccess: () => refresh(qc, adminKeys.pairs),
  });
}

export function useUpdatePair() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...patch
    }: {
      id: string;
      capOverride?: number | null;
      brandId?: string | null;
      warmupDay?: number;
      warmupPlanId?: string;
    }) => api(`/api/v1/pairs/${id}`, { method: "PATCH", json: patch }),
    onSuccess: () => refresh(qc, adminKeys.pairs),
  });
}

export const useWarmupPlans = () =>
  useQuery({
    queryKey: adminKeys.plans,
    queryFn: () => api<{ plans: WarmupPlan[] }>("/api/v1/warmup-plans").then((r) => r.plans),
    staleTime: 300_000,
  });

export interface AuditFilters {
  action: string;
}

export const useAuditLog = (filters: AuditFilters) =>
  useInfiniteQuery({
    queryKey: adminKeys.audit(filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "50" });
      if (filters.action) params.set("action", filters.action);
      if (pageParam) params.set("before", pageParam);
      return api<{ entries: AuditEntryDto[]; nextBefore: string | null }>(
        `/api/v1/audit?${params}`,
      );
    },
    getNextPageParam: (last) => last.nextBefore,
  });
