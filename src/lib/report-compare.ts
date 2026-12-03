// "Compare to" for the dashboard report: which earlier date range a report is
// measured against, what to call it, and the change between the two.
// Pure (no React, no fetch) so the range maths is unit-testable.

import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  differenceInCalendarMonths,
  endOfMonth,
  format,
  isSameDay,
  isValid,
  parseISO,
  startOfWeek,
} from "date-fns";

export type CompareMode = "previous" | "year" | "custom" | "off";

export interface CompareSpec {
  mode: CompareMode;
  /** `yyyy-MM-dd` the comparison range starts on (mode "custom" only). */
  customStart?: string;
}

type ViewType = "daily" | "weekly" | "monthly" | string;
interface PeriodLike {
  start: string;
  end: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const iso = (d: Date) => format(d, "yyyy-MM-dd");

/** The `compare` URL param: "previous" (default), "year", "off", or a
 *  `yyyy-MM-dd` custom start. Anything else falls back to the default. */
export function parseCompare(raw: string | null | undefined): CompareSpec {
  if (raw === "off") return { mode: "off" };
  if (raw === "year") return { mode: "year" };
  if (raw && ISO_DAY.test(raw) && isValid(parseISO(raw))) {
    return { mode: "custom", customStart: raw };
  }
  return { mode: "previous" };
}

/** Shift by whole months; a month-end date stays a month-end (Sep 30 back
 *  three months is Jun 30, and Nov 30 back three is Aug 31). */
function shiftMonths(d: Date, months: number): Date {
  const shifted = addMonths(d, months);
  return isSameDay(d, endOfMonth(d)) ? endOfMonth(shifted) : shifted;
}

/**
 * The date range to fetch for the comparison, like-for-like with the report
 * on screen: the same number of periods on the same period grid, and a
 * still-filling last period cut at the same point (Sun to Thu of this week
 * against Sun to Thu of that week).
 *
 * It is derived from the report's own `periods`, not the requested dates:
 * the weekly view rounds its start up to a week boundary, and the API may
 * clamp a long range, so the periods are what the charts actually show.
 * `startDate` (the requested start) only matters on Monthly, where the first
 * month can begin mid-month.
 */
export function compareRange(
  periods: PeriodLike[],
  startDate: string,
  viewType: ViewType,
  spec: CompareSpec,
  weekStartsOn: number = 0,
): { startDate: string; endDate: string } | null {
  const n = periods.length;
  if (spec.mode === "off" || n === 0) return null;
  const monthly = viewType === "monthly";
  const firstStart = periods[0].start;
  const from = parseISO(monthly && startDate > firstStart ? startDate : firstStart);
  const to = parseISO(periods[n - 1].end);
  if (!isValid(from) || !isValid(to)) return null;

  if (spec.mode === "custom") {
    const picked = parseISO(spec.customStart ?? "");
    if (!isValid(picked)) return null;
    if (monthly) {
      const months = differenceInCalendarMonths(from, picked);
      return { startDate: iso(picked), endDate: iso(shiftMonths(to, -months)) };
    }
    const start =
      viewType === "weekly"
        ? startOfWeek(picked, { weekStartsOn: weekStartsOn as 0 | 1 | 2 | 3 | 4 | 5 | 6 })
        : picked;
    return {
      startDate: iso(start),
      endDate: iso(addDays(start, differenceInCalendarDays(to, from))),
    };
  }

  if (monthly) {
    const months = spec.mode === "year" ? 12 : n;
    return { startDate: iso(shiftMonths(from, -months)), endDate: iso(shiftMonths(to, -months)) };
  }
  // 364 days = 52 weeks, so "last year" keeps the same weekdays and the
  // same week grid.
  const days = spec.mode === "year" ? 364 : viewType === "weekly" ? 7 * n : n;
  return { startDate: iso(addDays(from, -days)), endDate: iso(addDays(to, -days)) };
}

const UNIT: Record<string, string> = { daily: "day", weekly: "week", monthly: "month" };

/** What the comparison is, in words: "previous 13 weeks". */
export function compareName(spec: CompareSpec, viewType: ViewType, periodCount: number): string {
  const unit = UNIT[viewType] ?? "period";
  const span = periodCount === 1 ? unit : `${periodCount} ${unit}s`;
  if (spec.mode === "year") return "same period last year";
  if (spec.mode === "custom") {
    const d = parseISO(spec.customStart ?? "");
    return isValid(d) ? `${span} from ${format(d, "MMM d, yyyy")}` : span;
  }
  return periodCount === 1 ? `previous ${unit}` : `previous ${span}`;
}

/** "Jun 7 – Sep 5, 2026", or with both years when the range crosses one. */
export function formatDateRange(start: string, end: string): string {
  const s = parseISO(start);
  const e = parseISO(end);
  if (!isValid(s) || !isValid(e)) return `${start} – ${end}`;
  if (start === end) return format(s, "MMM d, yyyy");
  return s.getFullYear() === e.getFullYear()
    ? `${format(s, "MMM d")} – ${format(e, "MMM d, yyyy")}`
    : `${format(s, "MMM d, yyyy")} – ${format(e, "MMM d, yyyy")}`;
}

export type Delta =
  | { kind: "change"; pct: number; diff: number }
  /** Something now, nothing before: a percentage would be +Infinity. */
  | { kind: "new" }
  | null;

/** Change from `previous` to `current`. null when there is nothing to say
 *  (no comparison loaded, or nothing in either range). */
export function compareDelta(current: number, previous: number | null | undefined): Delta {
  if (previous === null || previous === undefined) return null;
  if (previous === 0) return current > 0 ? { kind: "new" } : null;
  return { kind: "change", pct: (current - previous) / previous, diff: current - previous };
}

/** "+11%", "-5%", "0%". Under 1% either way keeps one decimal so a small
 *  real change doesn't read as flat; from 11 times up it's a multiple ("56×"). */
export function formatDeltaPct(pct: number): string {
  const p = pct * 100;
  if (p === 0) return "0%";
  const sign = p > 0 ? "+" : "-";
  const abs = Math.abs(p);
  // +30900% is "310 times as much" — say that.
  if (p >= 1000) return `${(p / 100 + 1).toFixed(0)}×`;
  if (abs < 1) return `${sign}${abs.toFixed(1)}%`;
  return `${sign}${Math.round(abs)}%`;
}
