"use client";

import { HistoryIcon } from "lucide-react";
import { useState } from "react";
import { EmptyState, ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAuditLog } from "@/hooks/use-admin";
import { fmtDateTime } from "@/lib/format";

const ALL = "__all__";
const AREAS: Record<string, string> = {
  "auth.": "Sign-ins",
  "campaign.": "Campaigns",
  "pair.": "Pairs",
  "setting.": "Settings",
  "sending.": "Kill switch",
  "warmup.": "Warmup",
  "user.": "Users",
  "list.": "Lists",
  "import.": "Imports",
  "suppression.": "Suppressions",
  "template.": "Templates",
};

export default function AuditPage() {
  const [action, setAction] = useState("");
  const log = useAuditLog({ action });
  const rows = log.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every sign-in and every change, newest first. Entries cannot be edited."
        actions={
          <Select value={action || ALL} onValueChange={(v) => setAction(v === ALL ? "" : v)}>
            <SelectTrigger className="w-48" aria-label="Filter by area">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Everything</SelectItem>
              {Object.entries(AREAS).map(([k, label]) => (
                <SelectItem key={k} value={k}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      {log.isPending ? (
        <TableSkeleton rows={8} />
      ) : log.isError ? (
        <ErrorState error={log.error} onRetry={() => void log.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={HistoryIcon} title="No entries" />
      ) : (
        <>
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>What</TableHead>
                  <TableHead className="hidden lg:table-cell">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-muted-foreground whitespace-nowrap">
                      {fmtDateTime(r.createdAt)}
                    </TableCell>
                    <TableCell className="max-w-48 truncate">
                      {r.actor?.email ?? <span className="text-muted-foreground">system</span>}
                    </TableCell>
                    <TableCell>
                      <span className="font-mono text-xs">{r.action}</span>
                      {r.entityId ? (
                        <p className="text-muted-foreground max-w-48 truncate text-xs">
                          {r.entityType} {r.entityId}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden max-w-96 lg:table-cell">
                      <code
                        className="text-muted-foreground block truncate text-xs"
                        title={JSON.stringify(r.metadata)}
                      >
                        {JSON.stringify(r.metadata)}
                      </code>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {log.hasNextPage ? (
            <div className="mt-3 flex justify-center">
              <Button
                variant="outline"
                onClick={() => void log.fetchNextPage()}
                disabled={log.isFetchingNextPage}
              >
                {log.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
