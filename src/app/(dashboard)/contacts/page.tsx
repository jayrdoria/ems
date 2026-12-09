"use client";

import { ContactsTable } from "@/components/audience/contacts-table";
import { BackLink, PageHeader } from "@/components/page";

export default function ContactsPage() {
  return (
    <>
      <PageHeader
        back={<BackLink href="/lists" label="Lists" />}
        title="All contacts"
        description="Every contact across all lists."
      />
      <ContactsTable />
    </>
  );
}
