import { describe, expect, it } from "vitest";
import {
  addUtcDays,
  addUtcMonths,
  formatUtcDay,
  parseUtcDay,
  utcDayStart,
  utcDaysBetween,
  utcMonthStart,
} from "./time";

describe("UTC time helpers", () => {
  it("truncates to the UTC day regardless of local offset", () => {
    expect(utcDayStart(new Date("2026-12-08T23:59:59.999Z")).toISOString()).toBe(
      "2026-12-08T00:00:00.000Z",
    );
  });

  it("finds the month start and adds months across a year boundary", () => {
    expect(utcMonthStart(new Date("2026-12-31T10:00:00Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(formatUtcDay(addUtcMonths(new Date("2026-12-01T00:00:00Z"), 2))).toBe("2027-02-01");
    expect(formatUtcDay(addUtcMonths(new Date("2026-12-01T00:00:00Z"), -3))).toBe("2026-09-01");
  });

  it("parses and formats YYYY-MM-DD symmetrically", () => {
    expect(formatUtcDay(parseUtcDay("2026-02-28"))).toBe("2026-02-28");
  });

  it("rejects malformed and impossible days", () => {
    expect(() => parseUtcDay("2026-2-28")).toThrow();
    expect(() => parseUtcDay("2026-02-30")).toThrow();
    expect(() => parseUtcDay("2026-02-28T00:00:00Z")).toThrow();
  });

  it("lists every day in an inclusive range", () => {
    const days = utcDaysBetween(parseUtcDay("2026-12-30"), parseUtcDay("2027-01-02"));
    expect(days.map(formatUtcDay)).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
    expect(addUtcDays(parseUtcDay("2026-12-31"), 1).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});
