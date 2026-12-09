"use client";

import { BanIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState, ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { useIsAdmin } from "@/components/session-user";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import type { Suppression, SuppressionReason } from "@/hooks/types";
import { useAddSuppression, useRemoveSuppression, useSuppressions } from "@/hooks/use-audience";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { errorMessage } from "@/lib/api-client";
import { fmtDateTime } from "@/lib/format";

const REASONS: Record<SuppressionReason, string> = {
  UNSUBSCRIBE: "Unsubscribed",
  COMPLAINT: "Spam complaint",
  HARD_BOUNCE: "Hard bounce",
  SOFT_BOUNCE_LIMIT: "Repeated soft bounces",
  MANUAL: "Added manually",
  IMPORT: "Import",
};
const ALL = "__all__";

/** The recipient's own choice: never removable (EMS-PLAN §3.2). */
const permanent = (s: Suppression) => s.reason === "UNSUBSCRIBE" || s.reason === "COMPLAINT";

function AddSuppressionDialog() {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const add = useAddSuppression();

  function submit(e: FormEvent) {
    e.preventDefault();
    add.mutate(
      { email, ...(note.trim() ? { note } : {}) },
      {
        onSuccess: () => {
          toast.success(`${email.trim().toLowerCase()} will never be emailed`);
          setOpen(false);
          setEmail("");
          setNote("");
        },
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <PlusIcon />
          Suppress address
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Suppress an address</DialogTitle>
            <DialogDescription>
              No brand will email this address again, in any list or campaign.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="sup-email">Email</Label>
            <Input
              id="sup-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="sup-note">Note (optional)</Label>
            <Input
              id="sup-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={200}
              placeholder="e.g. asked by phone"
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={add.isPending || !email.trim()}>
              {add.isPending ? "Saving…" : "Suppress"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function SuppressionsPage() {
  const isAdmin = useIsAdmin();
  const [search, setSearch] = useState("");
  const [reason, setReason] = useState<SuppressionReason | "">("");
  const q = useDebouncedValue(search.trim().toLowerCase(), 300);
  const suppressions = useSuppressions(q, reason);
  const remove = useRemoveSuppression();
  const rows = suppressions.data?.pages.flatMap((p) => p.suppressions) ?? [];

  return (
    <>
      <PageHeader
        title="Suppressions"
        description="Addresses that are never emailed, by any brand. Checked when a campaign is queued and again right before sending."
        actions={<AddSuppressionDialog />}
      />

      <div className="mb-3 flex flex-col gap-2 sm:flex-row">
        <div className="relative sm:max-w-sm sm:flex-1">
          <SearchIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            type="search"
            placeholder="Search by email (starts with…)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
            aria-label="Search suppressions by email"
          />
        </div>
        <Select
          value={reason || ALL}
          onValueChange={(v) => setReason(v === ALL ? "" : (v as SuppressionReason))}
        >
          <SelectTrigger className="w-full sm:w-56" aria-label="Filter by reason">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All reasons</SelectItem>
            {(Object.keys(REASONS) as SuppressionReason[]).map((r) => (
              <SelectItem key={r} value={r}>
                {REASONS[r]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {suppressions.isPending ? (
        <TableSkeleton />
      ) : suppressions.isError ? (
        <ErrorState error={suppressions.error} onRetry={() => void suppressions.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={BanIcon}
          title={q || reason ? "No matching suppressions" : "No suppressions yet"}
          description="Unsubscribes, complaints and hard bounces are added here automatically."
        />
      ) : (
        <>
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead className="hidden md:table-cell">Source</TableHead>
                  <TableHead className="hidden sm:table-cell">Since</TableHead>
                  {isAdmin ? <TableHead className="w-0" /> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((s) => (
                  <TableRow key={s.email}>
                    <TableCell className="max-w-56 truncate font-medium" title={s.email}>
                      {s.email}
                    </TableCell>
                    <TableCell>
                      <Badge variant={permanent(s) ? "destructive" : "secondary"}>
                        {REASONS[s.reason]}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground hidden max-w-48 truncate md:table-cell">
                      {s.source ?? "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground hidden sm:table-cell">
                      {fmtDateTime(s.createdAt)}
                    </TableCell>
                    {isAdmin ? (
                      <TableCell>
                        {permanent(s) ? null : (
                          <ConfirmDialog
                            trigger={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Remove suppression for ${s.email}`}
                              >
                                <Trash2Icon />
                              </Button>
                            }
                            title="Allow email to this address again?"
                            description={`${s.email} (${REASONS[s.reason].toLowerCase()}) can be emailed again by every brand. Only do this if you know the reason no longer applies.`}
                            confirmLabel="Remove suppression"
                            onConfirm={() =>
                              remove.mutateAsync(s.email).then(
                                () => toast.success(`Removed ${s.email}`),
                                (error: unknown) => {
                                  toast.error(errorMessage(error));
                                  throw error;
                                },
                              )
                            }
                          />
                        )}
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {suppressions.hasNextPage ? (
            <div className="mt-3 flex justify-center">
              <Button
                variant="outline"
                onClick={() => void suppressions.fetchNextPage()}
                disabled={suppressions.isFetchingNextPage}
              >
                {suppressions.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
