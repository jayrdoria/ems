"use client";

import { RotateCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { isStaleActionError, reloadForStaleAction } from "@/lib/stale-action";

/**
 * Login failures that escape the forms (e.g. the Google button on a page left open across a
 * deploy). A stale page reloads itself once; anything else gets a plain retry.
 */
export default function LoginError({ error, reset }: { error: Error; reset: () => void }) {
  const stale = isStaleActionError(error);
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    if (stale && reloadForStaleAction()) setReloading(true);
  }, [stale]);

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-4 text-center">
        <h1 className="text-xl font-semibold tracking-tight">
          {stale ? "This page was updated" : "Sign-in could not be completed"}
        </h1>
        <p className="text-muted-foreground text-sm">
          {stale
            ? reloading
              ? "Reloading the latest version…"
              : "Reload the page to get the latest version, then sign in again."
            : "Something went wrong. Try again; if it keeps happening, tell an EMS admin."}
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
    </main>
  );
}
