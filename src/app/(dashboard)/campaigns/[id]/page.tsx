"use client";

import { PauseIcon, PencilIcon, PlayIcon, SendIcon, Trash2Icon, XIcon } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { CampaignForm, minutesToTime } from "@/components/campaigns/campaign-form";
import { useChecklist } from "@/components/campaigns/checklist";
import { CampaignStatusBadge } from "@/components/campaigns/status";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { BackLink, ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { useIsAdmin } from "@/components/session-user";
import { StatTile } from "@/components/stat-tile";
import { TestSendDialog } from "@/components/templates/test-send-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { CampaignAction, CampaignDetail } from "@/hooks/types";
import {
  LIVE_STATUSES,
  useCampaign,
  useCampaignAction,
  useCampaignSummary,
  useCampaignTestSend,
  useDeleteCampaign,
  useUpdateCampaign,
} from "@/hooks/use-campaigns";
import { errorMessage } from "@/lib/api-client";
import { fmtDateTime, fmtNumber, fmtPercent } from "@/lib/format";

function useRunAction() {
  const action = useCampaignAction();
  return (id: string, a: CampaignAction, success: string) =>
    action.mutateAsync({ id, action: a }).then(
      (c) => {
        toast.success(success);
        return c;
      },
      (e: unknown) => {
        toast.error(errorMessage(e));
        throw e;
      },
    );
}

function Facts({ c }: { c: CampaignDetail }) {
  const rows: [string, React.ReactNode][] = [
    ["Brand", c.brand.name],
    [
      "Template",
      <Link key="t" href={`/templates/${c.template.id}`} className="hover:underline">
        {c.template.name}
      </Link>,
    ],
    [
      "List",
      <Link key="l" href={`/lists/${c.list.id}`} className="hover:underline">
        {c.list.name}
      </Link>,
    ],
    ["Subject", c.subject],
    ["Preview text", c.preheader ?? "—"],
    ["Start", c.scheduledAt ? fmtDateTime(c.scheduledAt) : "As soon as scheduled"],
    [
      "Send window",
      c.sendWindowStart === null
        ? "Any time"
        : `${minutesToTime(c.sendWindowStart)}–${minutesToTime(c.sendWindowEnd)} UTC`,
    ],
    ["Throttle", c.throttlePerHour ? `${fmtNumber(c.throttlePerHour)} / hour` : "None"],
    [
      "Tracking",
      [c.trackOpens && "opens", c.trackClicks && "clicks"].filter(Boolean).join(", ") || "Off",
    ],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-muted-foreground text-xs">{k}</dt>
          <dd className="truncate">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function DraftReview({ c, onEdit }: { c: CampaignDetail; onEdit: () => void }) {
  const router = useRouter();
  const run = useRunAction();
  const del = useDeleteCampaign();
  const testSend = useCampaignTestSend(c.id);
  const { query, view } = useChecklist(c.id, true);
  const checklist = query.data;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Pre-send checklist</CardTitle>
          <CardDescription>Everything is checked again while sending.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {view}
          {checklist?.needsApproval ? (
            <Alert>
              <AlertTitle>Needs approval</AlertTitle>
              <AlertDescription>
                Campaigns over {fmtNumber(checklist.approvalThreshold)} recipients wait for an admin
                to approve them.
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <TestSendDialog
              defaultSubject={c.subject}
              askSubject={false}
              send={(input) =>
                testSend.mutateAsync({ emails: input.emails, firstName: input.firstName })
              }
            />
            <ConfirmDialog
              trigger={
                <Button disabled={!checklist?.ready}>
                  <SendIcon />
                  {checklist?.needsApproval ? "Submit for approval" : "Schedule sending"}
                </Button>
              }
              destructive={false}
              title={`Send "${c.name}" to ${fmtNumber(checklist?.recipients ?? 0)} people?`}
              description={
                c.scheduledAt
                  ? `It starts at ${fmtDateTime(c.scheduledAt)}. You can pause or cancel it until then.`
                  : "It starts within a minute. You can pause or cancel it at any time."
              }
              confirmLabel={checklist?.needsApproval ? "Submit" : "Schedule"}
              onConfirm={() =>
                run(
                  c.id,
                  "schedule",
                  checklist?.needsApproval ? "Submitted for approval" : "Campaign scheduled",
                )
              }
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Facts c={c} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onEdit}>
              <PencilIcon />
              Edit
            </Button>
            <ConfirmDialog
              trigger={
                <Button variant="outline">
                  <Trash2Icon />
                  Delete draft
                </Button>
              }
              title="Delete this draft?"
              description="Nothing has been sent; the draft is removed."
              confirmLabel="Delete"
              onConfirm={() =>
                del.mutateAsync(c.id).then(
                  () => {
                    toast.success("Draft deleted");
                    router.push("/campaigns");
                  },
                  (e: unknown) => {
                    toast.error(errorMessage(e));
                    throw e;
                  },
                )
              }
            />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function LiveView({ c }: { c: CampaignDetail }) {
  const live = LIVE_STATUSES.includes(c.status);
  const summary = useCampaignSummary(c.id, live);

  if (summary.isPending) return <TableSkeleton rows={4} />;
  if (summary.isError) {
    return <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />;
  }
  const s = summary.data;
  const b = s.byStatus;
  const finished = b.DELIVERED + b.BOUNCED_HARD + b.BOUNCED_SOFT + b.FAILED + b.SKIPPED;
  const inFlight = b.QUEUED + b.DISPATCHED + b.INJECTED + b.DEFERRED;
  const progress = s.recipients ? Math.round((finished / s.recipients) * 100) : 0;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Progress</CardTitle>
          <CardDescription>
            {fmtNumber(finished)} of {fmtNumber(s.recipients)} messages have a final result ·{" "}
            {fmtNumber(inFlight)} waiting or in transit
            {live ? " · updates every few seconds" : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-3">
          <Progress value={progress} aria-label="Campaign progress" />
          <span className="text-sm tabular-nums">{progress}%</span>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatTile
          testId="stat-delivered"
          label="Delivered"
          value={fmtNumber(s.delivered)}
          sub={`${fmtNumber(s.injected)} handed to the mail server`}
          help="Accepted by the recipient's mail server. It may still land in spam."
        />
        <StatTile
          label="Hard bounces"
          value={fmtPercent(s.rates.hardBounce, 2)}
          sub={`${fmtNumber(s.bounceHard)} addresses, now suppressed`}
          help="The address does not exist or refuses mail permanently. Keep below 2%; above that, sending pairs pause automatically."
        />
        <StatTile
          label="Spam complaints"
          value={fmtPercent(s.rates.complaint, 2)}
          sub={`${fmtNumber(s.complaints)} people`}
          help="Recipients who pressed 'Report spam'. Keep below 0.1%; above 0.2% sending pairs pause automatically."
        />
        <StatTile
          label="Opened (directional)"
          value={fmtPercent(s.rates.uniqueOpen)}
          sub={`${fmtNumber(s.uniqueOpens)} people · ${fmtNumber(s.machineOpens)} machine opens excluded`}
          help="People who opened at least once. Apple Mail and security scanners open automatically, so treat this as a trend, not an exact number."
        />
        <StatTile
          label="Clicked"
          value={fmtPercent(s.rates.uniqueClick)}
          sub={`${fmtNumber(s.uniqueClicks)} people · ${fmtNumber(s.botClicks)} bot clicks excluded`}
          help="People who clicked at least one link. Automated scanner clicks are filtered out."
        />
        <StatTile
          label="Unsubscribed"
          value={fmtPercent(s.rates.unsubscribe, 2)}
          sub={`${fmtNumber(s.unsubscribes)} people, never emailed again`}
          help="People who used the unsubscribe link or their mail app's unsubscribe button."
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Details</CardTitle>
        </CardHeader>
        <CardContent>
          <Facts c={c} />
        </CardContent>
      </Card>
    </div>
  );
}

export default function CampaignPage() {
  const { id } = useParams<{ id: string }>();
  const campaign = useCampaign(id);
  const isAdmin = useIsAdmin();
  const update = useUpdateCampaign(id);
  const run = useRunAction();
  const [editing, setEditing] = useState(false);

  if (campaign.isPending) return <TableSkeleton rows={6} />;
  if (campaign.isError) {
    return (
      <>
        <PageHeader back={<BackLink href="/campaigns" label="Campaigns" />} title="Campaign" />
        <ErrorState error={campaign.error} onRetry={() => void campaign.refetch()} />
      </>
    );
  }
  const c = campaign.data.campaign;
  const st = c.status;
  const canCancel = ["DRAFT", "PENDING_APPROVAL", "SCHEDULED", "SENDING", "PAUSED"].includes(st);

  return (
    <>
      <PageHeader
        back={<BackLink href="/campaigns" label="Campaigns" />}
        title={c.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <CampaignStatusBadge status={st} />
            {c.startedAt ? <span>Started {fmtDateTime(c.startedAt)}</span> : null}
            {c.completedAt ? <span>· Finished {fmtDateTime(c.completedAt)}</span> : null}
          </span>
        }
        actions={
          <>
            {st === "PENDING_APPROVAL" && isAdmin ? (
              <>
                <Button onClick={() => void run(c.id, "approve", "Approved and scheduled")}>
                  Approve
                </Button>
                <Button
                  variant="outline"
                  onClick={() => void run(c.id, "reject", "Sent back to draft")}
                >
                  Reject
                </Button>
              </>
            ) : null}
            {st === "SCHEDULED" || st === "SENDING" ? (
              <Button variant="outline" onClick={() => void run(c.id, "pause", "Campaign paused")}>
                <PauseIcon />
                Pause
              </Button>
            ) : null}
            {st === "PAUSED" ? (
              <Button onClick={() => void run(c.id, "resume", "Campaign resumed")}>
                <PlayIcon />
                Resume
              </Button>
            ) : null}
            {canCancel && st !== "DRAFT" ? (
              <ConfirmDialog
                trigger={
                  <Button variant="outline">
                    <XIcon />
                    Cancel campaign
                  </Button>
                }
                title="Cancel this campaign?"
                description="Messages not yet sent are dropped. This cannot be undone."
                confirmLabel="Cancel campaign"
                onConfirm={() => run(c.id, "cancel", "Campaign cancelled")}
              />
            ) : null}
          </>
        }
      />

      {st === "PENDING_APPROVAL" ? (
        <Alert className="mb-6">
          <AlertTitle>Waiting for an admin</AlertTitle>
          <AlertDescription>
            This campaign is over the approval threshold. An admin approves or rejects it under
            Admin → Approvals.
          </AlertDescription>
        </Alert>
      ) : null}

      {st === "DRAFT" ? (
        editing ? (
          <CampaignForm
            initial={c}
            submitLabel="Save changes"
            submitting={update.isPending}
            error={update.error}
            onSubmit={(input) =>
              update.mutate(input, {
                onSuccess: () => {
                  toast.success("Saved");
                  setEditing(false);
                },
                onError: (e) => toast.error(errorMessage(e)),
              })
            }
          />
        ) : (
          <DraftReview c={c} onEdit={() => setEditing(true)} />
        )
      ) : (
        <LiveView c={c} />
      )}
    </>
  );
}
