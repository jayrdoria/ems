"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { fmtNumber } from "@/lib/format";

export interface DailyPoint {
  day: string;
  delivered: number;
  injected: number;
}

const dayLabel = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/**
 * Single-series bar chart (delivered per UTC day): one hue, thin bars with rounded tops on a
 * shared baseline, a per-bar tooltip, and the same numbers as a table for screen readers.
 */
export function DailyBars({ points }: { points: DailyPoint[] }) {
  const max = Math.max(1, ...points.map((p) => p.delivered));
  const first = points[0];
  const last = points[points.length - 1];

  return (
    <figure className="space-y-2">
      <div className="flex gap-2">
        <div className="text-muted-foreground flex h-40 flex-col justify-between text-right text-[11px] tabular-nums">
          <span>{fmtNumber(max)}</span>
          <span>0</span>
        </div>
        <div
          className="border-border flex h-40 flex-1 items-end gap-0.5 border-b border-l"
          aria-hidden
        >
          {points.map((p) => (
            <Tooltip key={p.day}>
              <TooltipTrigger asChild>
                {/* Full-height hit target, larger than the bar itself. */}
                <div className="group flex h-full min-w-0 flex-1 cursor-default items-end">
                  <div
                    className="bg-primary/80 group-hover:bg-primary w-full rounded-t-[4px] transition-colors"
                    style={{
                      height: `${(p.delivered / max) * 100}%`,
                      minHeight: p.delivered ? 2 : 0,
                    }}
                  />
                </div>
              </TooltipTrigger>
              <TooltipContent>
                <p className="font-medium">{dayLabel(p.day)}</p>
                <p className="tabular-nums">{fmtNumber(p.delivered)} delivered</p>
                <p className="tabular-nums">{fmtNumber(p.injected)} sent</p>
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      </div>
      {first && last ? (
        <div className="text-muted-foreground flex justify-between pl-10 text-[11px]">
          <span>{dayLabel(first.day)}</span>
          <span>{dayLabel(last.day)}</span>
        </div>
      ) : null}
      <details className="text-sm">
        <summary className="text-muted-foreground cursor-pointer text-xs">Show as table</summary>
        <table className="mt-2 w-full text-xs">
          <thead>
            <tr className="text-muted-foreground text-left">
              <th className="py-1 font-normal">Day (UTC)</th>
              <th className="py-1 text-right font-normal">Sent</th>
              <th className="py-1 text-right font-normal">Delivered</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.day} className="border-t">
                <td className="py-1">{p.day}</td>
                <td className="py-1 text-right tabular-nums">{fmtNumber(p.injected)}</td>
                <td className="py-1 text-right tabular-nums">{fmtNumber(p.delivered)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
