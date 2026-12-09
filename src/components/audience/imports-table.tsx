"use client";

import { UploadIcon } from "lucide-react";
import Link from "next/link";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ImportJob, ImportStatus } from "@/hooks/types";
import { useImports, useLists } from "@/hooks/use-audience";
import { fmtDateTime, fmtNumber } from "@/lib/format";

const STATUS: Record<
  ImportStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
> = {
  UPLOADED: { label: "Needs mapping", variant: "outline" },
  PENDING: { label: "Queued", variant: "secondary" },
  RUNNING: { label: "Importing", variant: "secondary" },
  COMPLETED: { label: "Completed", variant: "default" },
  FAILED: { label: "Failed", variant: "destructive" },
  CANCELLED: { label: "Cancelled", variant: "outline" },
};

export function ImportStatusBadge({ status }: { status: ImportStatus }) {
  const s = STATUS[status];
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

export const isImportActive = (job: ImportJob) =>
  job.status === "PENDING" || job.status === "RUNNING";

/** All imports, or those of one list (newest first). Polls while any is running. */
export function ImportsTable({ listId, limit }: { listId?: string; limit?: number }) {
  const imports = useImports(listId);
  const lists = useLists();
  const listName = (id: string) => lists.data?.find((l) => l.id === id)?.name ?? "—";

  if (imports.isPending) return <TableSkeleton rows={3} />;
  if (imports.isError) {
    return <ErrorState error={imports.error} onRetry={() => void imports.refetch()} />;
  }
  const rows = limit ? imports.data.slice(0, limit) : imports.data;
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={UploadIcon}
        title="No imports yet"
        description="Upload a CSV to add contacts to a list."
      />
    );
  }

  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>File</TableHead>
            {listId ? null : <TableHead className="hidden sm:table-cell">List</TableHead>}
            <TableHead>Status</TableHead>
            <TableHead className="hidden text-right md:table-cell">Imported</TableHead>
            <TableHead className="hidden text-right lg:table-cell">Rejected</TableHead>
            <TableHead className="hidden md:table-cell">Started</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((job) => (
            <TableRow key={job.id}>
              <TableCell className="max-w-56">
                <Link
                  href={`/imports/${job.id}`}
                  className="block truncate font-medium hover:underline"
                  title={job.fileName}
                >
                  {job.fileName}
                </Link>
              </TableCell>
              {listId ? null : (
                <TableCell className="hidden max-w-48 truncate sm:table-cell">
                  {listName(job.listId)}
                </TableCell>
              )}
              <TableCell>
                {isImportActive(job) ? (
                  <div className="flex min-w-28 items-center gap-2">
                    <Progress value={job.progress} className="h-1.5" />
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {job.progress}%
                    </span>
                  </div>
                ) : (
                  <ImportStatusBadge status={job.status} />
                )}
              </TableCell>
              <TableCell className="hidden text-right tabular-nums md:table-cell">
                {fmtNumber(job.imported)}
              </TableCell>
              <TableCell className="hidden text-right tabular-nums lg:table-cell">
                {fmtNumber(job.invalid + job.duplicates + job.suppressed)}
              </TableCell>
              <TableCell className="text-muted-foreground hidden md:table-cell">
                {fmtDateTime(job.createdAt)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
