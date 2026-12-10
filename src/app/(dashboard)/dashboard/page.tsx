"use client";

import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CampaignStatusBadge } from "@/components/campaigns/status";
import { DailyBars, type DailyPoint } from "@/components/dashboard/daily-bars";
import { PairStatusBadge, WarmupBar } from "@/components/dashboard/pairs";
import { ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { useIsAdmin } from "@/components/session-user";
import { StatTile } from "@/components/stat-tile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Campaign, Overview, Pair } from "@/hooks/types";
import { useBrandStats, useKillSwitch, useOverview, usePairs } from "@/hooks/use-admin";
import { isSettling, useCampaigns, useCampaignSummary } from "@/hooks/use-campaigns";
import { fmtDateTime, fmtNumber, fmtPercent } from "@/lib/format";

const RANGES = { "7": "7 days", "30": "30 days", "90": "90 days" } as const;
type RangeKey = keyof typeof RANGES;

const utcDay = (d: Date) => d.toISOString().slice(0, 10);
function rangeFor(days: number) {
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  return { from: utcDay(from), to: utcDay(to) };
}

/** Every day of the range, zeros where nothing was sent (the API omits empty days). */
function fillSeries(o: Overview): DailyPoint[] {
  const byDay = new Map(o.series.map((s) => [s.day, s]));
  const out: DailyPoint[] = [];
  for (
    let t = Date.parse(`${o.range.from}T00:00:00Z`);
    t <= Date.parse(`${o.range.to}T00:00:00Z`);
    t += 86_400_000
  ) {
    const day = utcDay(new Date(t));
    const s = byDay.get(day);
    out.push({ day, delivered: s?.delivered ?? 0, injected: s?.injected ?? 0 });
  }
  return out;
}

interface Warning {
  key: string;
  text: React.ReactNode;
}

function useWarnings(pairs: Pair[] | undefined, campaigns: Campaign[] | undefined): Warning[] {
  const isAdmin = useIsAdmin();
  const ks = useKillSwitch();
  const out: Warning[] = [];
  if (ks.data?.active) out.push({ key: "ks", text: "All sending is halted by the kill switch." });
  for (const p of pairs ?? []) {
    if (p.status === "PAUSED") {
      out.push({
        key: `paused-${p.id}`,
        text: `Pair ${p.number} (${p.domain.name}) is paused${p.pausedReason ? `: ${p.pausedReason}` : ""}.`,
      });
    }
    const l = p.liveToday;
    const attempts = l.delivered + l.bounce_hard + l.bounce_soft;
    if (p.status === "ACTIVE" && attempts >= 50) {
      if (l.complaint / Math.max(1, l.delivered) > 0.001) {
        out.push({
          key: `cmp-${p.id}`,
          text: `Pair ${p.number}: complaints today are above 0.1% (${fmtNumber(l.complaint)}).`,
        });
      }
      if (l.bounce_hard / attempts > 0.02) {
        out.push({
          key: `bnc-${p.id}`,
          text: `Pair ${p.number}: hard bounces today are above 2% (${fmtNumber(l.bounce_hard)}).`,
        });
      }
    }
  }
  const pending = campaigns?.filter((c) => c.status === "PENDING_APPROVAL").length ?? 0;
  if (pending) {
    out.push({
      key: "approvals",
      text: isAdmin ? (
        <Link href="/admin/approvals" className="underline underline-offset-4">
          {pending} campaign{pending === 1 ? "" : "s"} waiting for your approval.
        </Link>
      ) : (
        `${pending} campaign${pending === 1 ? "" : "s"} waiting for admin approval.`
      ),
    });
  }
  return out;
}

function RecentCampaignRow({ c }: { c: Campaign }) {
  const started = c.status !== "DRAFT" && c.status !== "PENDING_APPROVAL";
  const summary = useCampaignSummary(c.id, isSettling(c));
  const s = started ? summary.data : undefined;
  return (
    <TableRow>
      <TableCell className="max-w-56">
        <Link href={`/campaigns/${c.id}`} className="block truncate font-medium hover:underline">
          {c.name}
        </Link>
      </TableCell>
      <TableCell>
        <CampaignStatusBadge status={c.status} />
      </TableCell>
      <TableCell className="text-right tabular-nums" data-testid={`recent-delivered-${c.id}`}>
        {s ? `${fmtNumber(s.delivered)} / ${fmtNumber(s.recipients)}` : "—"}
      </TableCell>
      <TableCell className="hidden text-right tabular-nums sm:table-cell">
        {s ? fmtPercent(s.rates.uniqueOpen) : "—"}
      </TableCell>
      <TableCell className="hidden text-right tabular-nums sm:table-cell">
        {s ? fmtPercent(s.rates.uniqueClick) : "—"}
      </TableCell>
    </TableRow>
  );
}

export default function DashboardPage() {
  const [rangeKey, setRangeKey] = useState<RangeKey>("30");
  const { from, to } = rangeFor(Number(rangeKey));
  const overview = useOverview(from, to);
  const brands = useBrandStats(from, to);
  const pairs = usePairs();
  const campaigns = useCampaigns();
  const warnings = useWarnings(pairs.data, campaigns.data);
  const o = overview.data;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={
          o?.computedAt
            ? `Totals update every few minutes (last ${fmtDateTime(o.computedAt)}). Days are UTC.`
            : "Totals update every few minutes. Days are UTC."
        }
        actions={
          <Tabs value={rangeKey} onValueChange={(v) => setRangeKey(v as RangeKey)}>
            <TabsList aria-label="Date range">
              {Object.entries(RANGES).map(([k, label]) => (
                <TabsTrigger key={k} value={k}>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        }
      />

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Warnings</CardTitle>
          </CardHeader>
          <CardContent>
            {warnings.length === 0 ? (
              <p className="flex items-center gap-2 text-sm">
                <CircleCheckIcon
                  className="size-4 text-emerald-600 dark:text-emerald-400"
                  aria-hidden
                />
                Nothing needs attention.
              </p>
            ) : (
              <ul className="space-y-2" aria-label="Warnings">
                {warnings.map((w) => (
                  <li key={w.key} className="flex items-start gap-2 text-sm">
                    <CircleAlertIcon
                      className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
                      aria-hidden
                    />
                    <span>
                      <span className="sr-only">Warning: </span>
                      {w.text}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {overview.isPending ? (
          <TableSkeleton rows={3} />
        ) : overview.isError ? (
          <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
        ) : o ? (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
              <StatTile
                label="Sent"
                value={fmtNumber(o.totals.injected)}
                sub={`${fmtNumber(o.totals.delivered)} delivered`}
                help="Messages handed to the mail server in this period."
              />
              <StatTile
                label="Delivered"
                value={fmtPercent(o.rates.deliveryRate)}
                help="Share of sent messages accepted by the recipient's server. Above 95% is healthy."
              />
              <StatTile
                label="Hard bounces"
                value={fmtPercent(o.rates.hardBounceRate, 2)}
                sub={fmtNumber(o.totals.bounceHard)}
                help="Addresses that don't exist. Keep below 2%: higher rates damage the domain's reputation."
              />
              <StatTile
                label="Complaints"
                value={fmtPercent(o.rates.complaintRate, 2)}
                sub={fmtNumber(o.totals.complaints)}
                help="People who pressed 'Report spam'. Keep below 0.1%; Gmail starts filtering above 0.3%."
              />
              <StatTile
                label="Opened"
                value={fmtPercent(o.rates.openRate)}
                sub="directional"
                help={o.notes.opens}
              />
              <StatTile
                label="Clicked"
                value={fmtPercent(o.rates.clickRate)}
                sub={`${fmtNumber(o.totals.unsubscribes)} unsubscribed`}
                help={o.notes.clicks}
              />
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Delivered per day</CardTitle>
              </CardHeader>
              <CardContent>
                <DailyBars points={fillSeries(o)} />
              </CardContent>
            </Card>
          </>
        ) : null}

        <div className="grid gap-6 xl:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent campaigns</CardTitle>
              <CardDescription>Exact, live numbers per campaign.</CardDescription>
            </CardHeader>
            <CardContent>
              {campaigns.isPending ? (
                <TableSkeleton rows={3} />
              ) : campaigns.isError ? (
                <ErrorState error={campaigns.error} onRetry={() => void campaigns.refetch()} />
              ) : campaigns.data.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  No campaigns yet.{" "}
                  <Link href="/campaigns/new" className="underline underline-offset-4">
                    Create one
                  </Link>
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Campaign</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Delivered</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">Opened</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">Clicked</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {campaigns.data.slice(0, 6).map((c) => (
                      <RecentCampaignRow key={c.id} c={c} />
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">By brand</CardTitle>
              <CardDescription>{brands.data?.notes.uniques}</CardDescription>
            </CardHeader>
            <CardContent>
              {brands.isPending ? (
                <TableSkeleton rows={2} />
              ) : brands.isError ? (
                <ErrorState error={brands.error} onRetry={() => void brands.refetch()} />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Brand</TableHead>
                      <TableHead className="text-right">Sent</TableHead>
                      <TableHead className="text-right">Delivered</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">Complaints</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">Opened</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {brands.data.brands.map((b) => (
                      <TableRow key={b.id}>
                        <TableCell className="font-medium">{b.name}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {fmtNumber(b.totals?.injected ?? 0)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {b.rates ? fmtPercent(b.rates.deliveryRate) : "—"}
                        </TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">
                          {b.rates ? fmtPercent(b.rates.complaintRate, 2) : "—"}
                        </TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">
                          {b.rates ? fmtPercent(b.rates.openRate) : "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Sending pairs & warmup</CardTitle>
            <CardDescription>
              Each pair is one IP + one domain. New pairs start with small daily caps that grow
              while bounces and complaints stay low.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {pairs.isPending ? (
              <TableSkeleton rows={4} />
            ) : pairs.isError ? (
              <ErrorState error={pairs.error} onRetry={() => void pairs.refetch()} />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Pair</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="hidden md:table-cell">Warmup day</TableHead>
                    <TableHead className="min-w-40">Used today / cap</TableHead>
                    <TableHead className="hidden text-right lg:table-cell">
                      Delivered today
                    </TableHead>
                    <TableHead className="hidden text-right lg:table-cell">
                      Bounces / complaints
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pairs.data.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell>
                        <p className="font-medium">#{p.number}</p>
                        <p className="text-muted-foreground text-xs">{p.domain.name}</p>
                      </TableCell>
                      <TableCell>
                        <PairStatusBadge status={p.status} />
                      </TableCell>
                      <TableCell className="hidden tabular-nums md:table-cell">
                        {p.warmup.day ?? "—"}
                      </TableCell>
                      <TableCell>
                        <WarmupBar used={p.warmup.usedToday} cap={p.warmup.capToday} />
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums lg:table-cell">
                        {fmtNumber(p.liveToday.delivered)}
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums lg:table-cell">
                        {fmtNumber(p.liveToday.bounce_hard)} / {fmtNumber(p.liveToday.complaint)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
