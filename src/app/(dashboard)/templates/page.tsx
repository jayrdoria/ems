"use client";

import { FileCode2Icon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { EmptyState, ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useTemplates } from "@/hooks/use-templates";
import { fmtBytes, fmtDateTime } from "@/lib/format";

export default function TemplatesPage() {
  const templates = useTemplates();
  const newButton = (
    <Button asChild>
      <Link href="/templates/new">
        <PlusIcon />
        New template
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Templates"
        description="Paste HTML exported from Mailcraft. Unsafe content is removed and a plain-text version is generated."
        actions={newButton}
      />

      {templates.isPending ? (
        <TableSkeleton />
      ) : templates.isError ? (
        <ErrorState error={templates.error} onRetry={() => void templates.refetch()} />
      ) : templates.data.length === 0 ? (
        <EmptyState
          icon={FileCode2Icon}
          title="No templates yet"
          description="Create one by pasting the HTML of a Mailcraft email."
          action={newButton}
        />
      ) : (
        <div className="rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead className="hidden sm:table-cell">Brand</TableHead>
                <TableHead className="hidden md:table-cell">Source</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Size</TableHead>
                <TableHead className="hidden lg:table-cell">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {templates.data.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="max-w-64">
                    <Link
                      href={`/templates/${t.id}`}
                      className="block truncate font-medium hover:underline"
                    >
                      {t.name}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">{t.brand.name}</TableCell>
                  <TableCell className="hidden md:table-cell">
                    <Badge variant="outline">
                      {t.source === "MAILCRAFT" ? "Mailcraft" : "Manual"}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">
                    {fmtBytes(t.sizeBytes)}
                  </TableCell>
                  <TableCell className="text-muted-foreground hidden lg:table-cell">
                    {fmtDateTime(t.updatedAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
