"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import type { Brand, Contact, ContactList, ImportJob, Suppression, SuppressionReason } from "./types";

export const keys = {
  brands: ["brands"] as const,
  lists: ["lists"] as const,
  list: (id: string) => ["lists", id] as const,
  contacts: (listId: string | undefined, q: string) => ["contacts", listId ?? "all", q] as const,
  imports: (listId?: string) => ["imports", listId ?? "all"] as const,
  import: (id: string) => ["import", id] as const,
  suppressions: (q: string, reason: string) => ["suppressions", q, reason] as const,
};

export const useBrands = () =>
  useQuery({ queryKey: keys.brands, queryFn: () => api<{ brands: Brand[] }>("/api/v1/brands").then((r) => r.brands), staleTime: 300_000 });

export const useLists = () =>
  useQuery({ queryKey: keys.lists, queryFn: () => api<{ lists: ContactList[] }>("/api/v1/lists").then((r) => r.lists) });

export const useList = (id: string) =>
  useQuery({ queryKey: keys.list(id), queryFn: () => api<{ list: ContactList }>(`/api/v1/lists/${id}`).then((r) => r.list) });

export function useCreateList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; description?: string; brandId?: string | null }) =>
      api<{ list: ContactList }>("/api/v1/lists", { method: "POST", json: input }).then((r) => r.list),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.lists }),
  });
}

export function useContacts(listId: string | undefined, q: string) {
  return useInfiniteQuery({
    queryKey: keys.contacts(listId, q),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "50" });
      if (listId) params.set("listId", listId);
      if (q) params.set("q", q);
      if (pageParam) params.set("cursor", pageParam);
      return api<{ contacts: Contact[]; nextCursor: string | null }>(`/api/v1/contacts?${params}`);
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useRemoveMember(listId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (contactId: string) => api(`/api/v1/lists/${listId}/members/${contactId}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["contacts", listId] });
      void qc.invalidateQueries({ queryKey: keys.list(listId) });
    },
  });
}

const isRunning = (i: ImportJob) => i.status === "PENDING" || i.status === "RUNNING";

export const useImports = (listId?: string) =>
  useQuery({
    queryKey: keys.imports(listId),
    queryFn: () => api<{ imports: ImportJob[] }>(`/api/v1/imports${listId ? `?listId=${listId}` : ""}`).then((r) => r.imports),
    refetchInterval: (query) => (query.state.data?.some(isRunning) ? 2_000 : false),
  });

export const useImport = (id: string) =>
  useQuery({
    queryKey: keys.import(id),
    queryFn: () => api<{ import: ImportJob }>(`/api/v1/imports/${id}`).then((r) => r.import),
    refetchInterval: (query) => (query.state.data && !isRunning(query.state.data) ? false : 1_000),
  });

export function useSuppressions(q: string, reason: SuppressionReason | "") {
  return useInfiniteQuery({
    queryKey: keys.suppressions(q, reason),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "50" });
      if (q) params.set("q", q);
      if (reason) params.set("reason", reason);
      if (pageParam) params.set("after", pageParam);
      return api<{ suppressions: Suppression[]; nextAfter: string | null }>(`/api/v1/suppressions?${params}`);
    },
    getNextPageParam: (last) => last.nextAfter,
  });
}

export function useAddSuppression() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; note?: string }) => api("/api/v1/suppressions", { method: "POST", json: input }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["suppressions"] }),
  });
}

export function useRemoveSuppression() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => api(`/api/v1/suppressions?email=${encodeURIComponent(email)}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["suppressions"] }),
  });
}
