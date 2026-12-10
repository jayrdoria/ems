"use client";

import { RotateCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { isStaleActionError, reloadForStaleAction } from "@/lib/stale-action";

/**
 * Errors inside signed-in pages. A page left open across a deploy reloads itself once;
 * anything else gets a retry (the shell and sidebar stay usable around it).
 */
export default function DashboardError({ error, reset }: { error: Error; reset: () => void }) {
  const stale = isStaleActionError(error);
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    if (stale && reloadForStaleAction()) setReloading(true);
  }, [stale]);

  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <div className="w-full max-w-sm space-y-4 text-center">
        <h1 className="text-xl font-semibold tracking-tight">
          {stale ? "This page was updated" : "Something went wrong"}
        </h1>
        <p className="text-muted-foreground text-sm">
          {stale
            ? reloading
              ? "Reloading the latest version…"
              : "Reload to get the latest version."
            : "Try again. If it keeps happening, tell an EMS admin."}
        </p>
        <Button
          onClick={() => (stale ? window.location.reload() : reset())}
          disabled={reloading}
          className="w-full"
        >
          <RotateCwIcon />
          {stale ? "Reload" : "Try again"}
        </Button>
      </div>
    </div>
  );
}
