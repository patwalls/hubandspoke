import { describe, it, expect } from "vitest";
import {
  axisTicks,
  capSeries,
  inProgressIndex,
  openDayIndices,
  periodAxisLabel,
  periodIndexFromChartClick,
  SERIES_SLOTS,
} from "./period-chart";

describe("inProgressIndex", () => {
  const periods = [
    { start: "2026-10-05", end: "2026-10-11" },
    { start: "2026-10-12", end: "2026-10-18" },
    { start: "2026-10-19", end: "2026-10-25" },
  ];
  it("flags the last period when today falls inside it", () => {
    expect(inProgressIndex(periods, "2026-10-20")).toBe(2);
  });
  it("is null once the range ends before today", () => {
    expect(inProgressIndex(periods, "2026-10-26")).toBeNull();
  });
});

describe("openDayIndices", () => {
  const days = (...ds: string[]) => ds.map((d) => ({ start: d, end: d }));
  it("flags today and later on a daily view", () => {
    expect(openDayIndices(days("2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"), "2026-12-03")).toEqual([2, 3]);
    expect(openDayIndices(days("2026-11-30", "2026-12-01"), "2026-12-03")).toEqual([]);
  });
  it("leaves weeks and months alone (they are cut like-for-like instead)", () => {
    expect(openDayIndices([{ start: "2026-11-29", end: "2026-12-03" }], "2026-12-03")).toEqual([]);
  });
  it("keeps everything when every day on screen is still open", () => {
    expect(openDayIndices(days("2026-12-03", "2026-12-04"), "2026-12-03")).toEqual([]);
  });
});

describe("capSeries", () => {
  const mk = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ key: `s${i}`, total: i }));
  const fold = (rest: { key: string; total: number }[]) => ({
    key: "other",
    total: rest.reduce((a, s) => a + s.total, 0),
  });

  it("leaves a chart within the colour slots alone", () => {
    const s = mk(SERIES_SLOTS);
    expect(capSeries(s, fold)).toBe(s);
  });
  it("folds the smallest into Other and keeps survivors in their order", () => {
    const out = capSeries(mk(10), fold);
    expect(out.map((s) => s.key)).toEqual([
      "s3", "s4", "s5", "s6", "s7", "s8", "s9", "other",
    ]);
    expect(out.at(-1)!.total).toBe(0 + 1 + 2);
  });
});

describe("periodAxisLabel", () => {
  it("shows a week's start date instead of its ordinal", () => {
    expect(periodAxisLabel({ label: "W37", start: "2026-10-19" })).toBe("Oct 19");
  });
  it("names a day by its date, and leaves a month alone", () => {
    expect(periodAxisLabel({ label: "Oct 2026", start: "2026-10-01", end: "2026-10-31" })).toBe("Oct 2026");
    expect(periodAxisLabel({ label: "10/19", start: "2026-10-19", end: "2026-10-19" })).toBe("Oct 19");
  });
});

describe("axisTicks", () => {
  const weeks = (first: string, n: number) =>
    Array.from({ length: n }, (_, i) => {
      const d = new Date(first + "T00:00:00");
      d.setDate(d.getDate() + 7 * i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      return { label: `W${i + 1}`, start: iso, end: iso };
    });

  it("always marks the first and last period, with the year on the first", () => {
    const ticks = axisTicks(weeks("2026-09-06", 13), 3);
    expect(ticks).toEqual([
      { label: "W1", text: "Sep 6, 2026" },
      { label: "W7", text: "Oct 18" },
      { label: "W13", text: "Nov 29" },
    ]);
  });
  it("says the year again when the range crosses into a new one", () => {
    const ticks = axisTicks(weeks("2026-12-06", 9), 3);
    expect(ticks.map((t) => t.text)).toEqual(["Dec 6, 2026", "Jan 3, 2027", "Jan 31"]);
  });
  it("never repeats a period on a short range", () => {
    expect(axisTicks(weeks("2026-09-06", 2), 6).map((t) => t.label)).toEqual(["W1", "W2"]);
    expect(axisTicks(weeks("2026-09-06", 1), 6)).toHaveLength(1);
    expect(axisTicks([], 6)).toEqual([]);
  });
  it("prints months as months", () => {
    const months = [
      { label: "Nov 2026", start: "2026-11-01", end: "2026-11-30" },
      { label: "Dec 2026", start: "2026-12-01", end: "2026-12-31" },
      { label: "Jan 2027", start: "2027-01-01", end: "2027-01-31" },
    ];
    expect(axisTicks(months, 3).map((t) => t.text)).toEqual(["Nov 2026", "Dec", "Jan 2027"]);
  });
});

describe("periodIndexFromChartClick", () => {
  it("reads the hovered period from Recharts' click state", () => {
    expect(periodIndexFromChartClick({ activeTooltipIndex: 3 }, 13)).toBe(3);
    // Recharts 3 can hand it over as a string.
    expect(periodIndexFromChartClick({ activeTooltipIndex: "0" }, 13)).toBe(0);
    expect(periodIndexFromChartClick({ activeIndex: 2 }, 13)).toBe(2);
  });
  it("is null for a click that wasn't over a period", () => {
    expect(periodIndexFromChartClick(null, 13)).toBeNull();
    expect(periodIndexFromChartClick({}, 13)).toBeNull();
    expect(periodIndexFromChartClick({ activeTooltipIndex: null }, 13)).toBeNull();
    expect(periodIndexFromChartClick({ activeTooltipIndex: "" }, 13)).toBeNull();
    expect(periodIndexFromChartClick({ activeTooltipIndex: 13 }, 13)).toBeNull();
    expect(periodIndexFromChartClick({ activeTooltipIndex: "1.5" }, 13)).toBeNull();
  });
});
