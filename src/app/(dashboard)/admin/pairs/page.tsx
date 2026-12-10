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
import { Switch } from "@/components/ui/switch";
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
import type { Pair, WarmupPlan } from "@/hooks/types";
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

/** The plan's cap for a warmup day (same rule as the server's stageCap). */
function planCapFor(plan: WarmupPlan | undefined, day: number): number | null {
  if (!plan || !Number.isInteger(day) || day < 1) return null;
  const stage = plan.stages.find((s) => day >= s.dayFrom && (s.dayTo === null || day <= s.dayTo));
  return stage?.dailyCap ?? 0;
}

function EditDialog({ pair, onClose }: { pair: Pair; onClose: () => void }) {
  const plans = useWarmupPlans();
  const update = useUpdatePair();
  const [brandId, setBrandId] = useState<string | null>(pair.brand?.id ?? null);
  const [day, setDay] = useState(pair.warmup.day?.toString() ?? "1");
  const [planId, setPlanId] = useState<string | null>(null);
  const [limitOn, setLimitOn] = useState(pair.warmup.capOverride !== null);
  const [limit, setLimit] = useState(pair.warmup.capOverride?.toString() ?? "");

  const plan =
    plans.data?.find((p) => p.id === planId) ??
    plans.data?.find((p) => p.name === pair.warmup.planName);
  const dayNumber = Number(day);
  const planCap = planCapFor(plan, dayNumber);
  const limitNumber = Number(limit);
  const limitError = !limitOn
    ? null
    : !limit || !Number.isInteger(limitNumber) || limitNumber < 1
      ? "Enter at least 1. To stop this pair completely, use Pause instead."
      : planCap !== null && limitNumber > planCap
        ? `Can't be higher than the plan's ${fmtNumber(planCap)} for day ${dayNumber}. The limit only goes up as the pair warms up.`
        : null;
  const dayError =
    !Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > 365
      ? "Enter a day from 1 to 365."
      : null;
  const effective =
    planCap === null ? null : limitOn && !limitError ? Math.min(planCap, limitNumber) : planCap;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (limitError || dayError) return;
    const capOverride = limitOn ? limitNumber : null;
    const patch = {
      ...(capOverride !== pair.warmup.capOverride ? { capOverride } : {}),
      ...(brandId !== (pair.brand?.id ?? null) ? { brandId } : {}),
      ...(dayNumber !== pair.warmup.day ? { warmupDay: dayNumber } : {}),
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
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form className="space-y-5" onSubmit={submit}>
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

          <fieldset className="space-y-3 rounded-xl border p-3">
            <legend className="px-1 text-sm font-medium">Warmup</legend>
            <p className="text-muted-foreground text-xs">
              A new pair starts with a small daily limit that grows step by step, so mailbox
              providers learn to trust it. Each night EMS moves the pair to the next day if bounces
              and complaints stayed low, or holds / steps it back if not.
            </p>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
              <div className="space-y-2">
                <Label htmlFor="p-plan">Plan</Label>
                <Select value={planId ?? ""} onValueChange={setPlanId}>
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
              <div className="space-y-2">
                <Label htmlFor="p-day">Day</Label>
                <Input
                  id="p-day"
                  type="number"
                  min={1}
                  max={365}
                  value={day}
                  onChange={(e) => setDay(e.target.value)}
                  aria-invalid={dayError ? true : undefined}
                />
              </div>
            </div>
            {dayError ? (
              <p className="text-destructive text-xs">{dayError}</p>
            ) : planCap !== null ? (
              <p className="text-sm">
                Day {dayNumber} allows <strong>{fmtNumber(planCap)}</strong> emails per day.
                <span className="text-muted-foreground">
                  {" "}
                  Change the day only to fix a mistake.
                </span>
              </p>
            ) : null}
          </fieldset>

          <fieldset className="space-y-3 rounded-xl border p-3">
            <legend className="px-1 text-sm font-medium">Extra limit (optional)</legend>
            <div className="flex items-start gap-3">
              <Switch id="p-limit-on" checked={limitOn} onCheckedChange={setLimitOn} />
              <div className="space-y-1">
                <Label htmlFor="p-limit-on">Send less than the warmup plan allows</Label>
                <p className="text-muted-foreground text-xs">
                  Only lowers the limit, never raises it. Stays on until you switch it off, even as
                  warmup grows.
                </p>
              </div>
            </div>
            {limitOn ? (
              <div className="space-y-2">
                <Label htmlFor="p-limit">Max emails per day</Label>
                <Input
                  id="p-limit"
                  type="number"
                  min={1}
                  max={planCap ?? undefined}
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                  aria-invalid={limitError ? true : undefined}
                  className="max-w-40"
                />
                {limitError ? <p className="text-destructive text-xs">{limitError}</p> : null}
              </div>
            ) : null}
          </fieldset>

          {effective !== null ? (
            <p
              className="bg-muted/60 rounded-lg px-3 py-2 text-sm"
              data-testid="pair-effective-limit"
            >
              This pair can send up to <strong>{fmtNumber(effective)}</strong> emails per day
              {pair.status !== "ACTIVE" ? " once it is active" : ""}.
            </p>
          ) : null}

          <DialogFooter>
            <Button type="submit" disabled={update.isPending || Boolean(limitError || dayError)}>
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
                    {p.server ? (
                      <p
                        className={`mt-1 text-xs ${p.server.ok ? "text-muted-foreground" : "text-destructive font-medium"}`}
                        title={p.server.detail ?? undefined}
                      >
                        {p.server.ok ? "Server reachable" : "Server unreachable"}
                        {p.server.checkedAt
                          ? ` · checked ${new Date(p.server.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                          : ""}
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
                        ? ` · limited to ${fmtNumber(p.warmup.capOverride)}/day`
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
