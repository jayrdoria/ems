"use client";

import { PlusIcon, SendIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CampaignStatusBadge } from "@/components/campaigns/status";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CampaignStatus } from "@/hooks/types";
import { useCampaigns } from "@/hooks/use-campaigns";
import { fmtDateTime, fmtNumber } from "@/lib/format";

const FILTERS: Record<string, { label: string; statuses: CampaignStatus[] | null }> = {
  all: { label: "All", statuses: null },
  active: { label: "Active", statuses: ["PENDING_APPROVAL", "SCHEDULED", "SENDING", "PAUSED"] },
  drafts: { label: "Drafts", statuses: ["DRAFT"] },
  done: { label: "Finished", statuses: ["COMPLETED", "CANCELLED", "FAILED"] },
};

export default function CampaignsPage() {
  const campaigns = useCampaigns();
  const [filter, setFilter] = useState("all");
  const statuses = FILTERS[filter]?.statuses ?? null;
  const rows = campaigns.data?.filter((c) => !statuses || statuses.includes(c.status)) ?? [];
  const newButton = (
    <Button asChild>
      <Link href="/campaigns/new">
        <PlusIcon />
        New campaign
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Draft, review, send and follow campaigns."
        actions={newButton}
      />
      <Tabs value={filter} onValueChange={setFilter} className="mb-3">
        <TabsList>
          {Object.entries(FILTERS).map(([key, f]) => (
            <TabsTrigger key={key} value={key}>
              {f.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {campaigns.isPending ? (
        <TableSkeleton />
      ) : campaigns.isError ? (
        <ErrorState error={campaigns.error} onRetry={() => void campaigns.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={SendIcon}
          title={filter === "all" ? "No campaigns yet" : "Nothing here"}
          description="A campaign sends one template to one list, for one brand."
          action={filter === "all" ? newButton : undefined}
        />
      ) : (
        <div className="rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden sm:table-cell">Brand</TableHead>
                <TableHead className="hidden lg:table-cell">List</TableHead>
                <TableHead className="hidden text-right md:table-cell">Recipients</TableHead>
                <TableHead className="hidden md:table-cell">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => (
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
                  <TableCell>
                    <CampaignStatusBadge status={c.status} />
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">{c.brand.name}</TableCell>
                  <TableCell className="hidden max-w-48 truncate lg:table-cell">
                    {c.list.name}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums md:table-cell">
                    {c.totalRecipients ? fmtNumber(c.totalRecipients) : "—"}
                  </TableCell>
                  <TableCell className="text-muted-foreground hidden md:table-cell">
                    {fmtDateTime(c.createdAt)}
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
