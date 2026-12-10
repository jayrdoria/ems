/**
 * The default warmup plan (EMS-PLAN §3.4, lower bound of each range) plus the production
 * decision D7 (2026-12-10): 30,000/day from day 29, then 35,000/day from day 36, so 9 pairs still
 * cover 300k/day when one is down. The global cap (GLOBAL_DAILY_SEND_CAP) keeps the total at 300k.
 */
export const DEFAULT_WARMUP_PLAN_NAME = "Default (EMS-PLAN 3.4 + 35k)";

export const DEFAULT_WARMUP_STAGES: readonly {
  dayFrom: number;
  dayTo: number | null;
  dailyCap: number;
}[] = [
  { dayFrom: 1, dayTo: 1, dailyCap: 200 },
  { dayFrom: 2, dayTo: 2, dailyCap: 400 },
  { dayFrom: 3, dayTo: 3, dailyCap: 800 },
  { dayFrom: 4, dayTo: 4, dailyCap: 1_500 },
  { dayFrom: 5, dayTo: 5, dailyCap: 2_500 },
  { dayFrom: 6, dayTo: 6, dailyCap: 4_000 },
  { dayFrom: 7, dayTo: 7, dailyCap: 6_000 },
  { dayFrom: 8, dayTo: 10, dailyCap: 8_000 },
  { dayFrom: 11, dayTo: 14, dailyCap: 14_000 },
  { dayFrom: 15, dayTo: 21, dailyCap: 20_000 },
  { dayFrom: 22, dayTo: 28, dailyCap: 27_000 },
  { dayFrom: 29, dayTo: 35, dailyCap: 30_000 },
  { dayFrom: 36, dayTo: null, dailyCap: 35_000 },
];
