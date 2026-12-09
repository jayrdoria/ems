"use client";

import { CheckSquareIcon } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { EmptyState, ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useSettings } from "@/hooks/use-admin";
import { useCampaignAction, useCampaigns } from "@/hooks/use-campaigns";
import { errorMessage } from "@/lib/api-client";
import { fmtDateTime, fmtNumber } from "@/lib/format";

export default function ApprovalsPage() {
  const campaigns = useCampaigns();
  const settings = useSettings();
  const action = useCampaignAction();
  const pending = campaigns.data?.filter((c) => c.status === "PENDING_APPROVAL") ?? [];
  const approval = settings.data?.["campaign.approval"];

  function act(id: string, a: "approve" | "reject") {
    action.mutate(
      { id, action: a },
      {
        onSuccess: () =>
          toast.success(a === "approve" ? "Approved and scheduled" : "Sent back to draft"),
        onError: (e) => toast.error(errorMessage(e)),
      },
    );
  }

  return (
    <>
      <PageHeader
        title="Approvals"
        description={
          approval
            ? approval.enabled
              ? `Operator campaigns over ${fmtNumber(approval.threshold)} recipients wait here. Change this in Settings.`
              : "Approval is switched off in Settings: every campaign is scheduled directly."
            : "Operator campaigns over the threshold wait here."
        }
      />
      {campaigns.isPending ? (
        <TableSkeleton />
      ) : campaigns.isError ? (
        <ErrorState error={campaigns.error} onRetry={() => void campaigns.refetch()} />
      ) : pending.length === 0 ? (
        <EmptyState icon={CheckSquareIcon} title="Nothing to approve" />
      ) : (
        <div className="rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Campaign</TableHead>
                <TableHead className="hidden sm:table-cell">Brand / list</TableHead>
                <TableHead className="hidden md:table-cell">Submitted</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pending.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="max-w-64">
                    <Link
                      href={`/campaigns/${c.id}`}
                      className="block truncate font-medium hover:underline"
                    >
                      {c.name}
                    </Link>
                    <p className="text-muted-foreground truncate text-xs">{c.subject}</p>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    {c.brand.name}
                    <p className="text-muted-foreground text-xs">{c.list.name}</p>
                  </TableCell>
                  <TableCell className="text-muted-foreground hidden md:table-cell">
                    {fmtDateTime(c.updatedAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        onClick={() => act(c.id, "approve")}
                        disabled={action.isPending}
                      >
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => act(c.id, "reject")}
                        disabled={action.isPending}
                      >
                        Reject
                      </Button>
                    </div>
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
