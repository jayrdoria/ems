"use client";

import { UploadIcon } from "lucide-react";
import Link from "next/link";
import { ImportsTable } from "@/components/audience/imports-table";
import { PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";

export default function ImportsPage() {
  return (
    <>
      <PageHeader
        title="Imports"
        description="CSV uploads into lists. Rejected rows can be downloaded from each import."
        actions={
          <Button asChild>
            <Link href="/imports/new">
              <UploadIcon />
              Import CSV
            </Link>
          </Button>
        }
      />
      <ImportsTable />
    </>
  );
}
