/** UTC date helpers. The send day boundary is UTC (ADR-0005). */

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Midnight UTC of the day containing `date`. */
export function utcDayStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** First day of the UTC month containing `date`. */
export function utcMonthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function addUtcMonths(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, date.getUTCDate()));
}

/** "YYYY-MM-DD" in UTC. */
export function formatUtcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Parses "YYYY-MM-DD" as a UTC day. Throws on anything else (including impossible dates). */
export function parseUtcDay(value: string): Date {
  if (!ISO_DAY.test(value)) throw new Error(`Invalid day "${value}", expected YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || formatUtcDay(date) !== value) {
    throw new Error(`Invalid day "${value}"`);
  }
  return date;
}

/** Every UTC day in [from, to], both inclusive. */
export function utcDaysBetween(from: Date, to: Date): Date[] {
  const days: Date[] = [];
  for (let d = utcDayStart(from); d <= utcDayStart(to); d = addUtcDays(d, 1)) days.push(d);
  return days;
}
