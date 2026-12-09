"use client";

import { DownloadIcon, ListIcon, UploadIcon } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { ImportStatusBadge, isImportActive } from "@/components/audience/imports-table";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { BackLink, ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { ImportJob } from "@/hooks/types";
import { useCancelImport, useImport, useInvalidateAudience, useList } from "@/hooks/use-audience";
import { errorMessage } from "@/lib/api-client";
import { fmtBytes, fmtDateTime, fmtNumber } from "@/lib/format";

const COUNTS: { key: keyof ImportJob; label: string; help: string }[] = [
  { key: "processedRows", label: "Rows read", help: "Data rows read from the file so far." },
  { key: "imported", label: "Added to list", help: "Contacts newly added to the list." },
  { key: "duplicates", label: "Duplicates", help: "Repeated in the file or already on the list." },
  { key: "invalid", label: "Invalid", help: "Bad email syntax, role accounts or bad values." },
  { key: "suppressed", label: "Suppressed", help: "Unsubscribed, bounced or blocked addresses." },
];

export default function ImportPage() {
  const { id } = useParams<{ id: string }>();
  const job = useImport(id);
  const list = useList(job.data?.listId ?? "");
  const cancel = useCancelImport();
  const invalidateAudience = useInvalidateAudience();

  // Member counts and contact pages change when an import finishes.
  const wasActive = useRef(false);
  const active = job.data ? isImportActive(job.data) : false;
  useEffect(() => {
    if (wasActive.current && !active) invalidateAudience();
    wasActive.current = active;
  }, [active, invalidateAudience]);

  if (job.isPending) return <TableSkeleton />;
  if (job.isError) {
    return (
      <>
        <PageHeader back={<BackLink href="/imports" label="Imports" />} title="Import" />
        <ErrorState error={job.error} onRetry={() => void job.refetch()} />
      </>
    );
  }

  const j = job.data;
  const rejected = j.invalid + j.duplicates + j.suppressed;
  const canCancel = active || j.status === "UPLOADED";

  return (
    <>
      <PageHeader
        back={<BackLink href="/imports" label="Imports" />}
        title={j.fileName}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <ImportStatusBadge status={j.status} />
            <span>
              {fmtBytes(j.fileSize)} · into{" "}
              <Link href={`/lists/${j.listId}`} className="underline-offset-4 hover:underline">
                {list.data?.name ?? "…"}
              </Link>{" "}
              · {fmtDateTime(j.createdAt)}
            </span>
          </span>
        }
        actions={
          <>
            {canCancel ? (
              <ConfirmDialog
                trigger={<Button variant="outline">Cancel import</Button>}
                title="Cancel this import?"
                description="Rows already imported stay on the list. The uploaded file is deleted."
                confirmLabel="Cancel import"
                onConfirm={() =>
                  cancel.mutateAsync(j.id).catch((e: unknown) => {
                    toast.error(errorMessage(e));
                    throw e;
                  })
                }
              />
            ) : null}
            {!active && j.invalid > 0 ? (
              <Button variant="outline" asChild>
                <a href={`/api/v1/imports/${j.id}/errors`} download>
                  <DownloadIcon />
                  Invalid rows (CSV)
                </a>
              </Button>
            ) : null}
            {j.status === "COMPLETED" ? (
              <Button asChild>
                <Link href={`/lists/${j.listId}`}>
                  <ListIcon />
                  View list
                </Link>
              </Button>
            ) : null}
          </>
        }
      />

      <div className="space-y-6">
        {active ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {j.status === "PENDING" ? "Waiting for a worker…" : "Importing…"}
              </CardTitle>
              <CardDescription>You can leave this page; the import keeps running.</CardDescription>
            </CardHeader>
            <CardContent className="flex items-center gap-3">
              <Progress value={j.progress} aria-label="Import progress" />
              <span className="text-sm tabular-nums">{j.progress}%</span>
            </CardContent>
          </Card>
        ) : null}

        {j.status === "UPLOADED" ? (
          <Alert>
            <AlertTitle>This file was uploaded but never started</AlertTitle>
            <AlertDescription>
              Cancel it and upload it again to choose the column mapping.
            </AlertDescription>
          </Alert>
        ) : null}

        {j.status === "FAILED" ? (
          <Alert variant="destructive">
            <AlertTitle>Import failed</AlertTitle>
            <AlertDescription>{j.error ?? "Unknown error"}</AlertDescription>
          </Alert>
        ) : null}

        {j.status === "COMPLETED" ? (
          <Alert>
            <AlertTitle>Import complete</AlertTitle>
            <AlertDescription>
              {fmtNumber(j.imported)} contacts added to the list
              {rejected ? `, ${fmtNumber(rejected)} rows skipped` : ""}.
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {COUNTS.map((c) => (
            <Card key={c.key} className="gap-1 py-4" data-testid={`count-${c.key}`}>
              <CardHeader className="px-4">
                <CardDescription>{c.label}</CardDescription>
                <CardTitle className="text-2xl tabular-nums">
                  {fmtNumber(j[c.key] as number)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-muted-foreground px-4 text-xs">{c.help}</CardContent>
            </Card>
          ))}
        </div>

        <Button variant="outline" asChild>
          <Link href={`/imports/new?listId=${j.listId}`}>
            <UploadIcon />
            Import another file into this list
          </Link>
        </Button>
      </div>
    </>
  );
}
