"use client";

import { MoreHorizontalIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { BrandSelect } from "@/components/audience/brand-select";
import { PairStatusBadge, WarmupBar } from "@/components/dashboard/pairs";
import { ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Pair } from "@/hooks/types";
import { usePairAction, usePairs, useUpdatePair, useWarmupPlans } from "@/hooks/use-admin";
import { errorMessage } from "@/lib/api-client";
import { fmtNumber } from "@/lib/format";

type Action = "activate" | "pause" | "resume" | "disable";
const ACTIONS: Record<Action, { label: string; when: Pair["status"][]; describe: string }> = {
  activate: {
    label: "Activate (start warmup)",
    when: ["DRAFT"],
    describe: "Starts warmup at day 1 today. DNS (SPF, DKIM, DMARC, PTR) must be verified first.",
  },
  pause: {
    label: "Pause",
    when: ["ACTIVE"],
    describe:
      "No more messages are sent through this pair, and queued ones wait in the mail server.",
  },
  resume: {
    label: "Resume",
    when: ["PAUSED"],
    describe: "Sending restarts within today's warmup cap.",
  },
  disable: {
    label: "Disable permanently",
    when: ["DRAFT", "ACTIVE", "PAUSED"],
    describe: "The pair is never used again (e.g. a burned IP or domain).",
  },
};

function ActionDialog({
  pair,
  action,
  onClose,
}: {
  pair: Pair;
  action: Action;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const run = usePairAction();
  const a = ACTIONS[action];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run.mutate(
              { id: pair.id, action, ...(reason.trim() ? { reason } : {}) },
              {
                onSuccess: () => {
                  toast.success(`Pair ${pair.number}: ${a.label.toLowerCase()} done`);
                  onClose();
                },
                onError: (err) => toast.error(errorMessage(err)),
              },
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {a.label}: pair {pair.number} ({pair.domain.name})
            </DialogTitle>
            <DialogDescription>{a.describe}</DialogDescription>
          </DialogHeader>
          <Input
            placeholder="Reason (recorded in the audit log)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            aria-label="Reason"
          />
          <DialogFooter>
            <Button
              type="submit"
              variant={action === "disable" ? "destructive" : "default"}
              disabled={run.isPending}
            >
              {a.label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ pair, onClose }: { pair: Pair; onClose: () => void }) {
  const plans = useWarmupPlans();
  const update = useUpdatePair();
  const [cap, setCap] = useState(pair.warmup.capOverride?.toString() ?? "");
  const [brandId, setBrandId] = useState<string | null>(pair.brand?.id ?? null);
  const [day, setDay] = useState(pair.warmup.day?.toString() ?? "");
  const [planId, setPlanId] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    const capValue = cap === "" ? null : Number(cap);
    const patch = {
      ...(capValue !== pair.warmup.capOverride ? { capOverride: capValue } : {}),
      ...(brandId !== (pair.brand?.id ?? null) ? { brandId } : {}),
      ...(day && Number(day) !== pair.warmup.day ? { warmupDay: Number(day) } : {}),
      ...(planId ? { warmupPlanId: planId } : {}),
    };
    if (Object.keys(patch).length === 0) return onClose();
    update.mutate(
      { id: pair.id, ...patch },
      {
        onSuccess: () => {
          toast.success(`Pair ${pair.number} updated`);
          onClose();
        },
        onError: (err) => toast.error(errorMessage(err)),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              Pair {pair.number} · {pair.domain.name}
            </DialogTitle>
            <DialogDescription>All changes are recorded in the audit log.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="p-brand">Brand</Label>
            <BrandSelect
              id="p-brand"
              value={brandId}
              onChange={setBrandId}
              allowAny
              anyLabel="Shared by all brands"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="p-plan">Warmup plan</Label>
            <Select value={planId} onValueChange={setPlanId}>
              <SelectTrigger id="p-plan" className="w-full">
                <SelectValue placeholder={pair.warmup.planName ?? "No plan"} />
              </SelectTrigger>
              <SelectContent>
                {plans.data?.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="p-day">Warmup day</Label>
              <Input
                id="p-day"
                type="number"
                min={1}
                max={365}
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-cap">Cap override / day</Label>
              <Input
                id="p-cap"
                type="number"
                min={0}
                placeholder="Plan cap"
                value={cap}
                onChange={(e) => setCap(e.target.value)}
              />
            </div>
          </div>
          <p className="text-muted-foreground text-xs">
            Warmup day normally moves by itself each night when the pair passes the health gates.
            Change it only to correct a mistake. The cap override can only lower the plan&apos;s
            cap, never raise it; leave it empty to use the plan&apos;s cap.
          </p>
          <DialogFooter>
            <Button type="submit" disabled={update.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function PairsPage() {
  const pairs = usePairs();
  const [dialog, setDialog] = useState<{ pair: Pair; action: Action | "edit" } | null>(null);

  return (
    <>
      <PageHeader
        title="Pairs & warmup"
        description="One IP + one domain each. Pairs pause automatically when complaints or bounces cross the safety thresholds."
      />
      {pairs.isPending ? (
        <TableSkeleton rows={8} />
      ) : pairs.isError ? (
        <ErrorState error={pairs.error} onRetry={() => void pairs.refetch()} />
      ) : (
        <div className="rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Pair</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden md:table-cell">Brand</TableHead>
                <TableHead className="hidden lg:table-cell">Warmup</TableHead>
                <TableHead className="min-w-40">Today</TableHead>
                <TableHead className="hidden xl:table-cell">Last health check</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pairs.data.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <p className="font-medium">
                      #{p.number} · {p.domain.name}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {p.ip} · {p.hostname}
                    </p>
                  </TableCell>
                  <TableCell>
                    <PairStatusBadge status={p.status} />
                    {p.pausedReason ? (
                      <p
                        className="text-muted-foreground mt-1 max-w-48 truncate text-xs"
                        title={p.pausedReason}
                      >
                        {p.pausedReason}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {p.brand?.name ?? "Shared"}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    {p.warmup.day ? `Day ${p.warmup.day}` : "Not started"}
                    <p className="text-muted-foreground text-xs">
                      {p.warmup.planName ?? "No plan"}
                      {p.warmup.capOverride !== null
                        ? ` · override ${fmtNumber(p.warmup.capOverride)}`
                        : ""}
                    </p>
                  </TableCell>
                  <TableCell>
                    <WarmupBar used={p.warmup.usedToday} cap={p.warmup.capToday} />
                  </TableCell>
                  <TableCell className="text-muted-foreground hidden text-xs xl:table-cell">
                    {p.lastSnapshot
                      ? `${p.lastSnapshot.day.slice(0, 10)} · ${p.lastSnapshot.decision ?? "—"}`
                      : "—"}
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Actions for pair ${p.number}`}
                        >
                          <MoreHorizontalIcon />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setDialog({ pair: p, action: "edit" })}>
                          Edit brand, plan, cap…
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {(Object.keys(ACTIONS) as Action[])
                          .filter((a) => ACTIONS[a].when.includes(p.status))
                          .map((a) => (
                            <DropdownMenuItem
                              key={a}
                              onSelect={() => setDialog({ pair: p, action: a })}
                            >
                              {ACTIONS[a].label}
                            </DropdownMenuItem>
                          ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {dialog?.action === "edit" ? (
        <EditDialog pair={dialog.pair} onClose={() => setDialog(null)} />
      ) : dialog ? (
        <ActionDialog pair={dialog.pair} action={dialog.action} onClose={() => setDialog(null)} />
      ) : null}
    </>
  );
}
