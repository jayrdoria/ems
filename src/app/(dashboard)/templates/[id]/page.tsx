"use client";

import { useParams } from "next/navigation";
import { BackLink, ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { TemplateEditor } from "@/components/templates/template-editor";
import { useTemplate } from "@/hooks/use-templates";

export default function TemplatePage() {
  const { id } = useParams<{ id: string }>();
  const template = useTemplate(id);

  if (template.isPending) return <TableSkeleton rows={8} />;
  if (template.isError) {
    return (
      <>
        <PageHeader back={<BackLink href="/templates" label="Templates" />} title="Template" />
        <ErrorState error={template.error} onRetry={() => void template.refetch()} />
      </>
    );
  }
  // Keyed by id: the editor's form state is initialised from the loaded template.
  return <TemplateEditor key={template.data.id} template={template.data} />;
}
