"use client";

import { useState, type FormEvent } from "react";
import { BrandSelect } from "@/components/audience/brand-select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { CampaignDetail, CampaignInput } from "@/hooks/types";
import { useLists } from "@/hooks/use-audience";
import { useTemplates } from "@/hooks/use-templates";
import { fieldError } from "@/lib/api-client";
import { fmtNumber } from "@/lib/format";

/** "HH:MM" (UTC) ↔ minutes from 00:00 UTC, as the API stores send windows. */
export const minutesToTime = (m: number | null) =>
  m === null
    ? ""
    : `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const timeToMinutes = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h === undefined || m === undefined ? null : h * 60 + m;
};
/** ISO ↔ the browser's local time for <input type="datetime-local">. */
const isoToLocal = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p className="text-destructive text-xs">{error}</p>
      ) : hint ? (
        <p className="text-muted-foreground text-xs">{hint}</p>
      ) : null}
    </div>
  );
}

export function CampaignForm({
  initial,
  submitLabel,
  submitting,
  error,
  onSubmit,
}: {
  initial?: CampaignDetail;
  submitLabel: string;
  submitting: boolean;
  error: unknown;
  onSubmit: (input: CampaignInput) => void;
}) {
  const lists = useLists();
  const templates = useTemplates();
  const [name, setName] = useState(initial?.name ?? "");
  const [brandId, setBrandId] = useState<string | null>(initial?.brandId ?? null);
  const [templateId, setTemplateId] = useState(initial?.templateId ?? "");
  const [listId, setListId] = useState(initial?.listId ?? "");
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const [preheader, setPreheader] = useState(initial?.preheader ?? "");
  const [scheduleAt, setScheduleAt] = useState(isoToLocal(initial?.scheduledAt ?? null));
  const [windowStart, setWindowStart] = useState(minutesToTime(initial?.sendWindowStart ?? null));
  const [windowEnd, setWindowEnd] = useState(minutesToTime(initial?.sendWindowEnd ?? null));
  const [throttle, setThrottle] = useState(initial?.throttlePerHour?.toString() ?? "");
  const [trackOpens, setTrackOpens] = useState(initial?.trackOpens ?? true);
  const [trackClicks, setTrackClicks] = useState(initial?.trackClicks ?? true);

  const brandTemplates = templates.data?.filter((t) => t.brandId === brandId) ?? [];
  const windowIncomplete = Boolean(windowStart) !== Boolean(windowEnd);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!brandId) return;
    onSubmit({
      name,
      brandId,
      templateId,
      listId,
      subject,
      preheader: preheader.trim() || null,
      scheduledAt: scheduleAt ? new Date(scheduleAt).toISOString() : null,
      sendWindowStart: windowStart ? timeToMinutes(windowStart) : null,
      sendWindowEnd: windowEnd ? timeToMinutes(windowEnd) : null,
      throttlePerHour: throttle ? Number(throttle) : null,
      trackOpens,
      trackClicks,
    });
  }

  const err = (f: string) => fieldError(error, f);
  const canSubmit =
    name.trim() && brandId && templateId && listId && subject.trim() && !windowIncomplete;

  return (
    <form onSubmit={submit} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Message</CardTitle>
          <CardDescription>Who sends it, what they get and to whom.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field id="c-name" label="Campaign name" hint="Internal only." error={err("name")}>
            <Input
              id="c-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={160}
              required
            />
          </Field>
          <Field id="c-brand" label="Brand" error={err("brandId")}>
            <BrandSelect
              id="c-brand"
              value={brandId}
              onChange={(v) => {
                setBrandId(v);
                setTemplateId("");
              }}
            />
          </Field>
          <Field
            id="c-template"
            label="Template"
            hint={
              brandId && brandTemplates.length === 0
                ? "This brand has no templates yet."
                : undefined
            }
            error={err("templateId")}
          >
            <Select value={templateId} onValueChange={setTemplateId} disabled={!brandId}>
              <SelectTrigger id="c-template" className="w-full">
                <SelectValue placeholder={brandId ? "Choose a template" : "Choose a brand first"} />
              </SelectTrigger>
              <SelectContent>
                {brandTemplates.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field id="c-list" label="List" error={err("listId")}>
            <Select value={listId} onValueChange={setListId}>
              <SelectTrigger id="c-list" className="w-full">
                <SelectValue placeholder="Choose a list" />
              </SelectTrigger>
              <SelectContent>
                {lists.data?.map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    {l.name} ({fmtNumber(l.memberCount)})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field id="c-subject" label="Subject" error={err("subject")}>
            <Input
              id="c-subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              maxLength={200}
              required
            />
          </Field>
          <Field
            id="c-preheader"
            label="Preview text (optional)"
            hint="Shown after the subject in most inboxes."
            error={err("preheader")}
          >
            <Input
              id="c-preheader"
              value={preheader}
              onChange={(e) => setPreheader(e.target.value)}
              maxLength={200}
            />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Delivery</CardTitle>
          <CardDescription>
            Daily warmup caps per sending pair always apply; these settings can only slow sending
            down further.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field
            id="c-schedule"
            label="Start at (your local time)"
            hint="Leave empty to start as soon as the campaign is scheduled."
            error={err("scheduledAt")}
          >
            <Input
              id="c-schedule"
              type="datetime-local"
              value={scheduleAt}
              onChange={(e) => setScheduleAt(e.target.value)}
            />
          </Field>
          <Field
            id="c-throttle"
            label="Max messages per hour (optional)"
            error={err("throttlePerHour")}
          >
            <Input
              id="c-throttle"
              type="number"
              min={1}
              max={1_000_000}
              value={throttle}
              onChange={(e) => setThrottle(e.target.value)}
            />
          </Field>
          <Field
            id="c-window-start"
            label="Daily send window (UTC, optional)"
            hint="Messages are only sent between these times every day."
            error={
              err("sendWindowEnd") ?? (windowIncomplete ? "Set both times, or neither." : undefined)
            }
          >
            <div className="flex items-center gap-2">
              <Input
                id="c-window-start"
                type="time"
                value={windowStart}
                onChange={(e) => setWindowStart(e.target.value)}
                aria-label="Window start (UTC)"
              />
              <span className="text-muted-foreground text-sm">to</span>
              <Input
                type="time"
                value={windowEnd}
                onChange={(e) => setWindowEnd(e.target.value)}
                aria-label="Window end (UTC)"
              />
            </div>
          </Field>
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <Switch id="c-opens" checked={trackOpens} onCheckedChange={setTrackOpens} />
              <Label htmlFor="c-opens">Track opens (adds an invisible image)</Label>
            </div>
            <div className="flex items-center gap-3">
              <Switch id="c-clicks" checked={trackClicks} onCheckedChange={setTrackClicks} />
              <Label htmlFor="c-clicks">Track clicks (links go through EMS)</Label>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button type="submit" disabled={submitting || !canSubmit}>
          {submitting ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
