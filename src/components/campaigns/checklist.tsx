"use client";

import { CircleAlertIcon, CircleCheckIcon, CircleXIcon } from "lucide-react";
import { cn } from "cn";
import { ErrorState, TableSkeleton } from "@/components/page";
import { useCampaignChecklist } from "@/hooks/use-campaigns";
import type { CampaignChecklist, CheckStatus } from "@/server/campaigns/checklist";

const ICON: Record<
  CheckStatus,
  { icon: typeof CircleCheckIcon; label: string; className: string }
> = {
  ok: { icon: CircleCheckIcon, label: "OK", className: "text-emerald-600 dark:text-emerald-400" },
  warn: { icon: CircleAlertIcon, label: "Check", className: "text-amber-600 dark:text-amber-400" },
  fail: { icon: CircleXIcon, label: "Blocking", className: "text-destructive" },
};

/** The pre-send checklist; status is always icon + word, never color alone. */
function ChecklistView({ checklist }: { checklist: CampaignChecklist }) {
  return (
    <ul className="divide-y rounded-xl border" aria-label="Pre-send checklist">
      {checklist.items.map((item) => {
        const s = ICON[item.status];
        return (
          <li key={item.key} className="flex gap-3 p-3" data-testid={`check-${item.key}`}>
            <s.icon className={cn("mt-0.5 size-4 shrink-0", s.className)} aria-hidden />
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-medium">
                {item.label} <span className={cn("text-xs", s.className)}>· {s.label}</span>
              </p>
              <p className="text-muted-foreground text-sm">{item.detail}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function useChecklist(campaignId: string, enabled: boolean) {
  const q = useCampaignChecklist(campaignId, enabled);
  const view = q.isPending ? (
    <TableSkeleton rows={4} />
  ) : q.isError ? (
    <ErrorState error={q.error} onRetry={() => void q.refetch()} />
  ) : (
    <ChecklistView checklist={q.data} />
  );
  return { query: q, view };
}
