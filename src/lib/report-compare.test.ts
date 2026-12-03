import { describe, it, expect } from "vitest";
import {
  compareDelta,
  compareName,
  compareRange,
  formatDateRange,
  formatDeltaPct,
  parseCompare,
} from "./report-compare";

describe("parseCompare", () => {
  it("defaults to the previous period", () => {
    expect(parseCompare(null)).toEqual({ mode: "previous" });
    expect(parseCompare("previous")).toEqual({ mode: "previous" });
    expect(parseCompare("nonsense")).toEqual({ mode: "previous" });
  });
  it("reads last year, off and a custom start date", () => {
    expect(parseCompare("year")).toEqual({ mode: "year" });
    expect(parseCompare("off")).toEqual({ mode: "off" });
    expect(parseCompare("2026-03-01")).toEqual({ mode: "custom", customStart: "2026-03-01" });
    expect(parseCompare("2026-13-45")).toEqual({ mode: "previous" });
  });
});

describe("compareRange", () => {
  // Sunday weeks; the last one is still filling (Sun Nov 29 to Thu Dec 3).
  const weekly = [
    { start: "2026-11-15", end: "2026-11-21" },
    { start: "2026-11-22", end: "2026-11-28" },
    { start: "2026-11-29", end: "2026-12-03" },
  ];

  it("weekly: steps back the same number of whole weeks, cutting the last one at the same weekday", () => {
    // Requested start (Nov 12) is mid-week; the report starts on W1, so does this.
    expect(compareRange(weekly, "2026-11-12", "weekly", { mode: "previous" })).toEqual({
      startDate: "2026-10-25",
      endDate: "2026-11-12",
    });
  });
  it("daily: the same number of days, right before", () => {
    const days = ["2026-12-01", "2026-12-02", "2026-12-03"].map((d) => ({ start: d, end: d }));
    expect(compareRange(days, "2026-12-01", "daily", { mode: "previous" })).toEqual({
      startDate: "2026-11-28",
      endDate: "2026-11-30",
    });
  });
  it("monthly: whole months back, month-ends stay month-ends", () => {
    const q3 = [
      { start: "2026-09-01", end: "2026-09-30" },
      { start: "2026-10-01", end: "2026-10-31" },
      { start: "2026-11-01", end: "2026-11-30" },
    ];
    expect(compareRange(q3, "2026-09-01", "monthly", { mode: "previous" })).toEqual({
      startDate: "2026-06-01",
      endDate: "2026-08-31",
    });
  });
  it("monthly: a range that starts mid-month is compared from the same day of the month", () => {
    const months = [
      { start: "2026-10-01", end: "2026-10-31" },
      { start: "2026-11-01", end: "2026-11-30" },
      { start: "2026-12-01", end: "2026-12-03" },
    ];
    expect(compareRange(months, "2026-10-12", "monthly", { mode: "previous" })).toEqual({
      startDate: "2026-07-12",
      endDate: "2026-09-03",
    });
  });
  it("last year: 52 weeks back on daily and weekly (same weekdays), 12 months on monthly", () => {
    expect(compareRange(weekly, "2026-11-12", "weekly", { mode: "year" })).toEqual({
      startDate: "2025-11-16",
      endDate: "2025-12-04",
    });
    const feb = [{ start: "2028-02-01", end: "2028-02-29" }];
    expect(compareRange(feb, "2028-02-01", "monthly", { mode: "year" })).toEqual({
      startDate: "2027-02-01",
      endDate: "2027-02-28",
    });
  });
  it("custom: the same length from the picked date, snapped to the week grid on weekly", () => {
    // Mar 4 2026 is a Wednesday; its Sunday week starts Mar 1.
    expect(
      compareRange(weekly, "2026-11-12", "weekly", { mode: "custom", customStart: "2026-03-04" }),
    ).toEqual({ startDate: "2026-03-01", endDate: "2026-03-19" });
    // Monday-start brand: the week of Mar 4 starts Mar 2.
    expect(
      compareRange(weekly, "2026-11-12", "weekly", { mode: "custom", customStart: "2026-03-04" }, 1)
        ?.startDate,
    ).toBe("2026-03-02");
  });
  it("is null when comparison is off or there is nothing on screen", () => {
    expect(compareRange(weekly, "2026-11-12", "weekly", { mode: "off" })).toBeNull();
    expect(compareRange([], "2026-11-12", "weekly", { mode: "previous" })).toBeNull();
  });
});

describe("compareName / formatDateRange", () => {
  it("names the comparison in the chart's own unit", () => {
    expect(compareName({ mode: "previous" }, "weekly", 13)).toBe("previous 13 weeks");
    expect(compareName({ mode: "previous" }, "daily", 1)).toBe("previous day");
    expect(compareName({ mode: "year" }, "monthly", 3)).toBe("same period last year");
    expect(compareName({ mode: "custom", customStart: "2026-03-01" }, "weekly", 13)).toBe(
      "13 weeks from Mar 1, 2026",
    );
  });
  it("prints the year once unless the range crosses one", () => {
    expect(formatDateRange("2026-06-07", "2026-09-05")).toBe("Jun 7 – Sep 5, 2026");
    expect(formatDateRange("2025-12-01", "2026-02-28")).toBe("Dec 1, 2025 – Feb 28, 2026");
    expect(formatDateRange("2026-12-03", "2026-12-03")).toBe("Dec 3, 2026");
  });
});

describe("compareDelta / formatDeltaPct", () => {
  it("gives the change against the earlier number", () => {
    expect(compareDelta(111, 100)).toEqual({ kind: "change", pct: 0.11, diff: 11 });
    expect(compareDelta(0, 20)).toEqual({ kind: "change", pct: -1, diff: -20 });
  });
  it("calls growth from nothing new, and says nothing when both are empty or nothing is loaded", () => {
    expect(compareDelta(5, 0)).toEqual({ kind: "new" });
    expect(compareDelta(0, 0)).toBeNull();
    expect(compareDelta(5, undefined)).toBeNull();
  });
  it("formats small, ordinary and huge changes readably", () => {
    expect(formatDeltaPct(0.114)).toBe("+11%");
    expect(formatDeltaPct(-0.05)).toBe("-5%");
    expect(formatDeltaPct(0)).toBe("0%");
    expect(formatDeltaPct(0.004)).toBe("+0.4%");
    expect(formatDeltaPct(55)).toBe("56×");
  });
});
