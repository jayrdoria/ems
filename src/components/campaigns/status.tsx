import { Badge } from "@/components/ui/badge";
import type { CampaignStatus } from "@/hooks/types";

const STATUS: Record<
  CampaignStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
> = {
  DRAFT: { label: "Draft", variant: "outline" },
  PENDING_APPROVAL: { label: "Awaiting approval", variant: "secondary" },
  SCHEDULED: { label: "Scheduled", variant: "secondary" },
  SENDING: { label: "Sending", variant: "default" },
  PAUSED: { label: "Paused", variant: "secondary" },
  COMPLETED: { label: "Completed", variant: "outline" },
  CANCELLED: { label: "Cancelled", variant: "outline" },
  FAILED: { label: "Failed", variant: "destructive" },
};

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  const s = STATUS[status];
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
