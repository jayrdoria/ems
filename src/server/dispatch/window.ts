/**
 * Send window in minutes after 00:00 UTC, [start, end). end < start wraps past midnight
 * (e.g. 22:00–02:00). Both null = no window.
 */
export function isWithinSendWindow(start: number | null, end: number | null, now: Date): boolean {
  if (start === null || end === null) return true;
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** Hour bucket key for per-campaign throttles, e.g. "2026-12-08T14". */
export function hourBucket(now: Date): string {
  return now.toISOString().slice(0, 13);
}
