"use client";

import { OctagonXIcon } from "lucide-react";
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useKillSwitch } from "@/hooks/use-admin";
import { fmtDateTime } from "@/lib/format";
import { useIsAdmin } from "./session-user";

/** Shown on every page while all sending is halted. */
export function KillSwitchBanner() {
  const ks = useKillSwitch();
  const isAdmin = useIsAdmin();
  if (!ks.data?.active) return null;
  return (
    <Alert variant="destructive" className="mb-6" role="alert">
      <OctagonXIcon />
      <AlertTitle>All sending is halted (kill switch)</AlertTitle>
      <AlertDescription>
        <p>
          {ks.data.reason ? `${ks.data.reason} · ` : ""}
          {ks.data.changedBy ? `by ${ks.data.changedBy}` : ""}
          {ks.data.changedAt ? ` on ${fmtDateTime(ks.data.changedAt)}` : ""}
        </p>
        {isAdmin ? (
          <Link href="/admin/settings" className="font-medium underline underline-offset-4">
            Review in Settings
          </Link>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
