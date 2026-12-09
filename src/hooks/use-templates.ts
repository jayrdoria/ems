"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { refresh } from "./query-utils";
import type { PreparedTemplate, Template, TemplateSummary } from "./types";

export const templateKeys = {
  all: ["templates"] as const,
  one: (id: string) => ["template", id] as const,
  preview: (html: string, text: string) => ["template-preview", html, text] as const,
};

export const useTemplates = () =>
  useQuery({
    queryKey: templateKeys.all,
    queryFn: () =>
      api<{ templates: TemplateSummary[] }>("/api/v1/templates").then((r) => r.templates),
  });

export const useTemplate = (id: string | null) =>
  useQuery({
    queryKey: templateKeys.one(id ?? "new"),
    enabled: id !== null,
    queryFn: () => api<{ template: Template }>(`/api/v1/templates/${id}`).then((r) => r.template),
  });

/** Server-side sanitize + text + warnings for the HTML being edited (debounced by the caller). */
export const useTemplatePreview = (html: string, text: string) =>
  useQuery({
    queryKey: templateKeys.preview(html, text),
    enabled: html.trim().length > 0,
    placeholderData: (previous) => previous,
    queryFn: () =>
      api<PreparedTemplate>("/api/v1/templates/preview", {
        method: "POST",
        json: { html, ...(text ? { text } : {}) },
      }),
  });

type SaveResult = { template: Omit<Template, "brand" | "warnings">; warnings: string[] };

export function useCreateTemplate() {
  const qc = useQueryClient();
  return useMutation({
    /** Omit `text` to generate the plain-text part from the HTML. */
    mutationFn: (input: { name: string; brandId: string; html: string; text?: string }) =>
      api<SaveResult>("/api/v1/templates", { method: "POST", json: input }),
    onSuccess: () => refresh(qc, templateKeys.all),
  });
}

/** Send only changed fields: content changes are refused once a campaign used the template. */
export function useUpdateTemplate(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { name?: string; html?: string; text?: string }) =>
      api<SaveResult>(`/api/v1/templates/${id}`, { method: "PATCH", json: patch }),
    onSuccess: (data) => {
      void refresh(qc, templateKeys.all);
      qc.setQueryData<Template>(templateKeys.one(id), (prev) =>
        prev ? { ...prev, ...data.template, warnings: data.warnings } : prev,
      );
    },
  });
}

export function useDeleteTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/v1/templates/${id}`, { method: "DELETE" }),
    onSuccess: () => refresh(qc, templateKeys.all),
  });
}

export const useTestSendAllowlist = () =>
  useQuery({
    queryKey: ["test-send-allowlist"],
    queryFn: () => api<{ allowlist: string[] }>("/api/v1/test-send").then((r) => r.allowlist),
  });

export const useTemplateTestSend = (id: string) =>
  useMutation({
    mutationFn: (input: { emails: string[]; subject: string; firstName?: string }) =>
      api<{ sent: number; pair: number }>(`/api/v1/templates/${id}/test-send`, {
        method: "POST",
        json: input,
      }),
  });
