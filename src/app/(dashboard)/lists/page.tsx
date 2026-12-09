"use client";

import { ListIcon, PlusIcon, UploadIcon } from "lucide-react";
import Link from "next/link";
import { CreateListDialog } from "@/components/audience/create-list-dialog";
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
import { useLists } from "@/hooks/use-audience";
import { fmtDateTime, fmtNumber } from "@/lib/format";

export default function ListsPage() {
  const lists = useLists();

  return (
    <>
      <PageHeader
        title="Lists & contacts"
        description="Contacts are shared across lists; suppressions apply everywhere."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/contacts">All contacts</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/imports/new">
                <UploadIcon />
                Import CSV
              </Link>
            </Button>
            <CreateListDialog
              trigger={
                <Button>
                  <PlusIcon />
                  New list
                </Button>
              }
            />
          </>
        }
      />

      {lists.isPending ? (
        <TableSkeleton />
      ) : lists.isError ? (
        <ErrorState error={lists.error} onRetry={() => void lists.refetch()} />
      ) : lists.data.length === 0 ? (
        <EmptyState
          icon={ListIcon}
          title="No lists yet"
          description="Create a list, then import a CSV of contacts into it."
          action={<CreateListDialog trigger={<Button>Create the first list</Button>} />}
        />
      ) : (
        <div className="rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead className="hidden sm:table-cell">Brand</TableHead>
                <TableHead className="text-right">Contacts</TableHead>
                <TableHead className="hidden md:table-cell">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lists.data.map((list) => (
                <TableRow key={list.id}>
                  <TableCell className="max-w-64">
                    <Link href={`/lists/${list.id}`} className="font-medium hover:underline">
                      {list.name}
                    </Link>
                    {list.description ? (
                      <p className="text-muted-foreground truncate text-xs">{list.description}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    {list.brand?.name ?? <span className="text-muted-foreground">Any brand</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {fmtNumber(list.memberCount)}
                  </TableCell>
                  <TableCell className="text-muted-foreground hidden md:table-cell">
                    {fmtDateTime(list.createdAt)}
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
