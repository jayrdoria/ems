"use client";

import { OctagonXIcon, PlayIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Settings } from "@/hooks/types";
import { useKillSwitch, useSetKillSwitch, useSetSetting, useSettings } from "@/hooks/use-admin";
import { errorMessage } from "@/lib/api-client";
import { fmtDateTime } from "@/lib/format";

function KillSwitchCard() {
  const ks = useKillSwitch();
  const set = useSetKillSwitch();
  const [reason, setReason] = useState("");
  const active = ks.data?.active ?? false;

  const toggle = () =>
    set.mutateAsync({ active: !active, ...(reason.trim() ? { reason } : {}) }).then(
      () => {
        toast.success(active ? "Sending resumed" : "All sending halted");
        setReason("");
      },
      (e: unknown) => {
        toast.error(errorMessage(e));
        throw e;
      },
    );

  return (
    <Card className={active ? "border-destructive" : undefined}>
      <CardHeader>
        <CardTitle className="text-base">Kill switch</CardTitle>
        <CardDescription>
          Stops every campaign immediately, including messages already queued in the mail server.
          Use it for an incident (blocklisting, wrong list, complaint spike).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm" data-testid="kill-switch-state">
          {active ? (
            <>
              <span className="text-destructive font-medium">Sending is halted</span>
              {ks.data?.reason ? ` · ${ks.data.reason}` : ""}
              {ks.data?.changedBy
                ? ` · ${ks.data.changedBy}, ${fmtDateTime(ks.data.changedAt)}`
                : ""}
            </>
          ) : (
            "Sending is running normally."
          )}
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            placeholder={active ? "Note (optional)" : "Reason (shown to everyone)"}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            aria-label="Reason"
          />
          <ConfirmDialog
            trigger={
              <Button variant={active ? "default" : "destructive"} disabled={ks.isPending}>
                {active ? <PlayIcon /> : <OctagonXIcon />}
                {active ? "Resume sending" : "Halt all sending"}
              </Button>
            }
            destructive={!active}
            title={active ? "Resume all sending?" : "Halt all sending now?"}
            description={
              active
                ? "Campaigns continue where they stopped, within today's caps."
                : "Every campaign stops before its next message. Nothing is lost; resume continues where it stopped."
            }
            confirmLabel={active ? "Resume" : "Halt sending"}
            onConfirm={toggle}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function ApprovalCard({ value }: { value: Settings["campaign.approval"] }) {
  const set = useSetSetting();
  const [enabled, setEnabled] = useState(value.enabled);
  const [threshold, setThreshold] = useState(String(value.threshold));
  const dirty = enabled !== value.enabled || Number(threshold) !== value.threshold;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Large-campaign approval</CardTitle>
        <CardDescription>
          Operator campaigns above the threshold need an admin&apos;s approval. Admin campaigns
          never do.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-3">
          <Switch id="approval-on" checked={enabled} onCheckedChange={setEnabled} />
          <Label htmlFor="approval-on">Require approval</Label>
        </div>
        <div className="max-w-xs space-y-2">
          <Label htmlFor="approval-threshold">Threshold (recipients)</Label>
          <Input
            id="approval-threshold"
            type="number"
            min={0}
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            disabled={!enabled}
          />
        </div>
        <Button
          disabled={!dirty || set.isPending || threshold === ""}
          onClick={() =>
            set.mutate(
              { key: "campaign.approval", value: { enabled, threshold: Number(threshold) } },
              {
                onSuccess: () => toast.success("Approval setting saved"),
                onError: (e) => toast.error(errorMessage(e)),
              },
            )
          }
        >
          Save
        </Button>
      </CardContent>
    </Card>
  );
}

function AllowlistCard({ value }: { value: string[] }) {
  const set = useSetSetting();
  const [text, setText] = useState(value.join("\n"));
  const emails = text
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const dirty = emails.join("\n") !== value.join("\n");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Test-send inboxes</CardTitle>
        <CardDescription>
          Test emails can only go to these addresses (the team&apos;s own inboxes), one per line, at
          most 50.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          className="font-mono text-xs"
          aria-label="Test-send allowlist"
        />
        <Button
          disabled={!dirty || set.isPending}
          onClick={() =>
            set.mutate(
              { key: "testSend.allowlist", value: [...new Set(emails)] },
              {
                onSuccess: () => toast.success("Test inboxes saved"),
                onError: (e) => toast.error(errorMessage(e)),
              },
            )
          }
        >
          Save
        </Button>
      </CardContent>
    </Card>
  );
}

export default function SettingsPage() {
  const settings = useSettings();
  return (
    <>
      <PageHeader title="Settings" description="Every change here is recorded in the audit log." />
      <div className="space-y-6">
        <KillSwitchCard />
        {settings.isPending ? (
          <TableSkeleton rows={4} />
        ) : settings.isError ? (
          <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
        ) : (
          <div className="grid gap-6 lg:grid-cols-2">
            <ApprovalCard
              key={JSON.stringify(settings.data["campaign.approval"])}
              value={settings.data["campaign.approval"]}
            />
            <AllowlistCard
              key={settings.data["testSend.allowlist"].join(",")}
              value={settings.data["testSend.allowlist"]}
            />
          </div>
        )}
      </div>
    </>
  );
}
