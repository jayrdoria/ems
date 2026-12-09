"use client";

import { Trash2Icon, UploadIcon } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import { ContactsTable } from "@/components/audience/contacts-table";
import { ImportsTable } from "@/components/audience/imports-table";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { BackLink, ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useDeleteList, useList } from "@/hooks/use-audience";
import { errorMessage } from "@/lib/api-client";
import { fmtNumber } from "@/lib/format";

export default function ListPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const list = useList(id);
  const del = useDeleteList();

  if (list.isPending) return <TableSkeleton />;
  if (list.isError) {
    return (
      <>
        <PageHeader back={<BackLink href="/lists" label="Lists" />} title="List" />
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      </>
    );
  }

  return (
    <>
      <PageHeader
        back={<BackLink href="/lists" label="Lists" />}
        title={list.data.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span>{fmtNumber(list.data.memberCount)} contacts</span>
            <Badge variant="outline">{list.data.brand?.name ?? "Any brand"}</Badge>
            {list.data.description ? <span>· {list.data.description}</span> : null}
          </span>
        }
        actions={
          <>
            <Button asChild>
              <Link href={`/imports/new?listId=${list.data.id}`}>
                <UploadIcon />
                Import CSV
              </Link>
            </Button>
            <ConfirmDialog
              trigger={
                <Button variant="outline" aria-label="Delete list">
                  <Trash2Icon />
                  <span className="hidden sm:inline">Delete</span>
                </Button>
              }
              title={`Delete "${list.data.name}"?`}
              description="The list and its memberships are deleted. Contacts and suppressions stay. Lists used by a campaign cannot be deleted."
              confirmLabel="Delete list"
              onConfirm={() =>
                del.mutateAsync(list.data.id).then(
                  () => {
                    toast.success("List deleted");
                    router.push("/lists");
                  },
                  (error: unknown) => {
                    toast.error(errorMessage(error));
                    throw error;
                  },
                )
              }
            />
          </>
        }
      />

      <section className="mb-8 space-y-3">
        <h2 className="text-lg font-medium">Recent imports</h2>
        <ImportsTable listId={list.data.id} limit={5} />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-medium">Contacts</h2>
        <ContactsTable listId={list.data.id} />
      </section>
    </>
  );
}
