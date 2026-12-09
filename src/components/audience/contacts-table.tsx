"use client";

import { SearchIcon, UserXIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Contact } from "@/hooks/types";
import { useContacts, useRemoveMember } from "@/hooks/use-audience";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { errorMessage } from "@/lib/api-client";
import { fmtDateTime } from "@/lib/format";

function ContactStatus({ contact }: { contact: Contact }) {
  if (contact.suppressed) return <Badge variant="destructive">Suppressed</Badge>;
  if (contact.status === "INVALID") return <Badge variant="outline">Invalid</Badge>;
  return <Badge variant="secondary">Active</Badge>;
}

function fullName(c: Contact): string {
  return [c.firstName, c.lastName].filter(Boolean).join(" ");
}

/** Contacts of one list (with remove) or of all lists. Search is by email prefix. */
export function ContactsTable({ listId }: { listId?: string }) {
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim().toLowerCase(), 300);
  const contacts = useContacts(listId, q);
  const remove = useRemoveMember(listId ?? "");
  const rows = contacts.data?.pages.flatMap((p) => p.contacts) ?? [];

  return (
    <div className="space-y-3">
      <div className="relative max-w-sm">
        <SearchIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
        <Input
          type="search"
          placeholder="Search by email (starts with…)"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-8"
          aria-label="Search contacts by email"
        />
      </div>

      {contacts.isPending ? (
        <TableSkeleton />
      ) : contacts.isError ? (
        <ErrorState error={contacts.error} onRetry={() => void contacts.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={UsersIcon}
          title={q ? "No contacts match" : "No contacts yet"}
          description={q ? `Nothing starts with "${q}".` : "Import a CSV to add contacts."}
        />
      ) : (
        <>
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead className="hidden sm:table-cell">Name</TableHead>
                  <TableHead className="hidden lg:table-cell">Brands</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden md:table-cell">Added</TableHead>
                  {listId ? <TableHead className="w-0" /> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="max-w-56 truncate font-medium" title={c.email}>
                      {c.email}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{fullName(c) || "—"}</TableCell>
                    <TableCell className="hidden lg:table-cell">
                      {c.brandSlugs.length ? c.brandSlugs.join(", ") : "—"}
                    </TableCell>
                    <TableCell>
                      <ContactStatus contact={c} />
                    </TableCell>
                    <TableCell className="text-muted-foreground hidden md:table-cell">
                      {fmtDateTime(c.createdAt)}
                    </TableCell>
                    {listId ? (
                      <TableCell>
                        <ConfirmDialog
                          trigger={
                            <Button variant="ghost" size="icon-sm" aria-label={`Remove ${c.email}`}>
                              <UserXIcon />
                            </Button>
                          }
                          title="Remove from list?"
                          description={`${c.email} stays in other lists and is not suppressed. To stop all mail to this address, add it to suppressions instead.`}
                          confirmLabel="Remove"
                          onConfirm={() =>
                            remove.mutateAsync(c.id).then(
                              () => toast.success(`Removed ${c.email}`),
                              (error: unknown) => {
                                toast.error(errorMessage(error));
                                throw error;
                              },
                            )
                          }
                        />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {contacts.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="outline"
                onClick={() => void contacts.fetchNextPage()}
                disabled={contacts.isFetchingNextPage}
              >
                {contacts.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
