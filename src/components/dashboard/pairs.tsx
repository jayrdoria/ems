import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import type { PairStatus } from "@/hooks/types";
import { fmtNumber } from "@/lib/format";

const STATUS: Record<
  PairStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
> = {
  DRAFT: { label: "Not ready", variant: "outline" },
  ACTIVE: { label: "Active", variant: "default" },
  PAUSED: { label: "Paused", variant: "destructive" },
  DISABLED: { label: "Disabled", variant: "outline" },
};

export function PairStatusBadge({ status }: { status: PairStatus }) {
  const s = STATUS[status];
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

/** Today's usage against the warmup cap (a meter: one value, one bound). */
export function WarmupBar({ used, cap }: { used: number; cap: number }) {
  const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
  return (
    <div className="space-y-1">
      <Progress value={pct} className="h-1.5" aria-label={`${pct}% of today's cap used`} />
      <p className="text-muted-foreground text-xs tabular-nums">
        {fmtNumber(used)} / {fmtNumber(cap)}
      </p>
    </div>
  );
}
