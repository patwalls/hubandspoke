// Pure helpers behind the dashboard's chart views (period-chart.tsx).
// Kept free of React so the trend maths and the series cap are unit-testable.

import { format } from "date-fns";

type PeriodLike = { label: string; start: string; end?: string };

const day = (iso: string) => new Date(iso + "T00:00:00");
const isWeek = (p: PeriodLike) => /^W\d+$/.test(p.label);
const isDay = (p: PeriodLike) => !isWeek(p) && p.end !== undefined && p.start === p.end;

/** A period's short name. Weekly labels are ordinals (W1…W104) and daily
 *  ones are bare 10/19 — both become the date ("Oct 19", a week by its
 *  first day). Monthly labels ("Oct 2026") already say it. */
export function periodAxisLabel(p: PeriodLike): string {
  return isWeek(p) || isDay(p) ? format(day(p.start), "MMM d") : p.label;
}

export interface AxisTick {
  /** The period's `label` — the chart's x value. */
  label: string;
  /** What the axis prints there. */
  text: string;
}

/**
 * The x-axis ticks: at most `max`, evenly spread, always the first and the
 * last period, so every chart says when it starts and ends. The first tick
 * and any tick that crosses into a new year carry the year ("Sep 6, 2026",
 * "Jan 3, 2027"); the rest stay short.
 */
export function axisTicks(periods: PeriodLike[], max: number): AxisTick[] {
  const n = periods.length;
  if (n === 0) return [];
  const count = Math.max(1, Math.min(max, n));
  const indices =
    count === 1
      ? [0]
      : Array.from(new Set(Array.from({ length: count }, (_, k) => Math.round((k * (n - 1)) / (count - 1)))));
  let lastYear: number | null = null;
  return indices.map((i) => {
    const p = periods[i];
    const d = day(p.start);
    const withYear = d.getFullYear() !== lastYear;
    lastYear = d.getFullYear();
    const monthly = !isWeek(p) && !isDay(p);
    const text = monthly
      ? format(d, withYear ? "MMM yyyy" : "MMM")
      : format(d, withYear ? "MMM d, yyyy" : "MMM d");
    return { label: p.label, text };
  });
}

/** A period whose end date is today or later is still filling up — the
 *  current week on the weekly view. Charts draw it dashed and trends leave
 *  it out, otherwise every brand looks like it's falling off a cliff on
 *  Monday. Returns the index of that period, or null. */
export function inProgressIndex(
  periods: { start: string; end: string }[],
  today: string,
): number | null {
  const last = periods.length - 1;
  if (last < 0) return null;
  const p = periods[last];
  return p.start <= today && p.end >= today ? last : null;
}

/**
 * Daily view: the days that aren't over yet (today, and the UTC-tomorrow the
 * default range reaches into). A day can't be cut like-for-like the way a
 * still-filling week is cut at the same weekday, so "8 days ending this
 * morning vs 8 full days" reads as a drop that isn't there: the change vs
 * the comparison range leaves these days out on both sides. Empty on weekly
 * and monthly views, and when every day on screen is open (the Today
 * preset), where there would be nothing left to compare.
 */
export function openDayIndices(periods: { start: string; end: string }[], today: string): number[] {
  const open = periods.flatMap((p, i) => (p.start === p.end && p.start >= today ? [i] : []));
  return open.length === periods.length ? [] : open;
}

/** Number of categorical colour slots (--viz-1 … --viz-8). */
export const SERIES_SLOTS = 8;

/** Keep a chart at or under SERIES_SLOTS series: past that, the biggest
 *  (by `total`) SERIES_SLOTS - 1 stay and the rest fold into one "Other"
 *  entry built by `fold`. Survivors keep their incoming order so colours
 *  don't reshuffle when the metric tab changes the ranking. */
export function capSeries<T extends { total: number }>(
  series: T[],
  fold: (rest: T[]) => T,
): T[] {
  if (series.length <= SERIES_SLOTS) return series;
  const keep = new Set(
    [...series].sort((a, b) => b.total - a.total).slice(0, SERIES_SLOTS - 1),
  );
  const rest = series.filter((s) => !keep.has(s));
  return [...series.filter((s) => keep.has(s)), fold(rest)];
}

/**
 * Which period a click on a Recharts chart landed on, or null. Recharts 3
 * hands the chart's onClick its hover state, where the index arrives as
 * `activeTooltipIndex` (a number, or a string like "3") — and is missing
 * when the click wasn't over a period (the axis gutter, the legend).
 */
export function periodIndexFromChartClick(state: unknown, count: number): number | null {
  if (!state || typeof state !== "object") return null;
  const raw = (state as { activeTooltipIndex?: unknown; activeIndex?: unknown }).activeTooltipIndex ??
    (state as { activeIndex?: unknown }).activeIndex;
  if (raw === null || raw === undefined || raw === "") return null;
  const i = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(i) || i < 0 || i >= count) return null;
  return i;
}
