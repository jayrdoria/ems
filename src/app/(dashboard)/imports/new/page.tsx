import { Suspense } from "react";
import { ImportWizard } from "@/components/audience/import-wizard";
import { BackLink, PageHeader, TableSkeleton } from "@/components/page";

export default function NewImportPage() {
  return (
    <>
      <PageHeader back={<BackLink href="/imports" label="Imports" />} title="Import contacts" />
      {/* useSearchParams needs a Suspense boundary */}
      <Suspense fallback={<TableSkeleton rows={3} />}>
        <ImportWizard />
      </Suspense>
    </>
  );
}
