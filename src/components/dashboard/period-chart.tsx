"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Period } from "@/types";
import type { PeriodTopPost } from "@/lib/period-top-post";
import { axisTicks, periodAxisLabel } from "@/lib/period-chart";
import { compareDelta, formatDateRange, formatDeltaPct, type Delta } from "@/lib/report-compare";
import { cn } from "@/lib/utils";
import { trackUsage } from "@/lib/usage/track";
import { periodIndexFromChartClick } from "@/lib/period-chart";

/** The chart views PeriodTable can swap its table for. */
export type ChartView = "lines" | "multiples" | "stacked";

export interface ChartSeries {
  key: string;
  label: string;
  icon?: ReactNode;
  /** One value per period, aligned with `periods`. */
  values: number[];
  total: number;
  /** A CSS colour (a --viz-N token) — assigned by the caller in fixed slot
   *  order so a series keeps its colour across views and metric tabs. */
  color: string;
  /** The same series over the comparison range: one value per comparison
   *  period, lined up with `values` by position (first with first). */
  compare?: SeriesCompare;
}

export interface SeriesCompare {
  values: number[];
  total: number;
  /** Set when part of the range can't be compared fairly (a day that isn't
   *  over): the two totals with that part left out. The change, and the
   *  "vs" number, use these. */
  basis?: { now: number; before: number };
}

/** A series' change against the comparison range. */
function seriesDelta(s: { total: number; compare?: SeriesCompare }): Delta {
  if (!s.compare) return null;
  return compareDelta(s.compare.basis?.now ?? s.total, s.compare.basis?.before ?? s.compare.total);
}
/** The comparison number a series is measured against. */
function beforeTotal(s: { compare?: SeriesCompare }): number {
  return s.compare?.basis?.before ?? s.compare?.total ?? 0;
}

/** The range the charts are compared against (drawn dotted). */
export interface ChartCompare {
  /** Comparison periods, lined up with the chart's `periods` by position. */
  periods: Period[];
  /** In words: "previous 13 weeks". */
  name: string;
  /** Its dates: "Jun 7 – Sep 5, 2026". */
  range: string;
  /** Replaces "in the <name>" after the "vs" number when the change covers
   *  only part of the range (see SeriesCompare.basis). */
  basisNote?: string;
}

interface PeriodChartProps {
  view: ChartView;
  series: ChartSeries[];
  periods: Period[];
  /** Index of the still-filling period (drawn faded), or null. */
  partialIndex: number | null;
  /** Per-period totals across every row, for the tooltip footer. Omitted
   *  for ratio metrics (views per post) where a sum means nothing. */
  periodTotals?: number[];
  /** Every row combined (the table's Total row): a toggleable line on
   *  Lines, a number on Stacked (the stack is the total), the first tile
   *  on Per <group>. */
  totalSeries?: ChartSeries;
  /** Set once the comparison range has loaded; every view then draws it
   *  dotted and says the change. */
  compare?: ChartCompare | null;
  formatValue: (v: number) => string;
  /** Where clicking a period goes: the posts behind that point (the same
   *  link as the table's Total cell for that period). null = not clickable
   *  (nothing posted, or no brand to link into). Lines + Stacked only. */
  periodHref?: (i: number) => string | null;
  /** Where clicking one series at a period goes: that series' posts in it
   *  (the table cell's link). null = fall back to `periodHref`. Stacked
   *  segments and Per-<group> tiles; `__total` is never asked. */
  seriesHref?: (key: string, i: number) => string | null;
  /** The period's most-viewed post, which the tooltip names. */
  topPost?: (i: number) => PeriodTopPost | null;
}

export function formatPeriodRange(p: Period): string {
  const s = new Date(p.start + "T00:00:00");
  const e = new Date(p.end + "T00:00:00");
  if (p.start === p.end) return format(s, "EEEE, MMMM do, yyyy");
  return `${format(s, "EEEE, MMMM do")} to ${format(e, "EEEE, MMMM do")}`;
}

/** A period's dates for a tooltip: "Nov 22 – Nov 28, 2026". */
function periodDates(p: Period): string {
  return formatDateRange(p.start, p.end);
}

function inProgressName(p: Period): string {
  const axis = periodAxisLabel(p);
  if (p.label === axis) return p.label;
  return /^W\d+$/.test(p.label) ? `the week of ${axis}` : axis;
}

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Headline figures: exact while they're short, three significant digits
 *  past that ("33.8M"), so a row of tiles can be read at a glance. The
 *  exact number stays in the hover title and the tooltips. */
const headlineCompact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: 3,
});
function headline(v: number, exact: (v: number) => string): string {
  if (v === 0) return "0";
  return Math.abs(v) >= 100_000 ? headlineCompact.format(v) : exact(v);
}

const AXIS_TICK = { fill: "var(--muted-foreground)", fontSize: 11 };
const CHART_HEIGHT = 320;
/** The comparison line: dotted, thinner and lighter than the line it shadows. */
const COMPARE_LINE = {
  strokeWidth: 1.5,
  strokeDasharray: "1 5",
  strokeLinecap: "round" as const,
  strokeOpacity: 0.75,
};
/** Past this many lines, dotted twins for all of them turn into spaghetti —
 *  they show for the one being pointed at instead. */
const COMPARE_ALL_UP_TO = 3;

export function PeriodChart(props: PeriodChartProps) {
  if (props.view === "multiples") return <SmallMultiples {...props} />;
  return <SeriesChart {...props} />;
}

// ── Change vs the comparison range ────────────────────────────────────────

const UP_TEXT = "text-emerald-700 dark:text-emerald-400";
const DOWN_TEXT = "text-red-700 dark:text-red-400";

/** Up / down / flat against the comparison. `chip` is the pill on tiles and
 *  the headline; `text` is the bare coloured figure inside legends and
 *  tooltips. Renders nothing when there is nothing to compare. */
function DeltaBadge({
  delta,
  title,
  variant = "chip",
  large = false,
}: {
  delta: Delta;
  title?: string;
  variant?: "chip" | "text";
  large?: boolean;
}) {
  if (!delta) return null;
  const pct = delta.kind === "change" ? delta.pct : 1;
  const dir = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
  const Icon = dir === "up" ? ArrowUpRight : dir === "down" ? ArrowDownRight : Minus;
  const text = delta.kind === "new" ? "new" : formatDeltaPct(delta.pct);
  if (variant === "text") {
    return (
      <span
        title={title}
        data-delta={dir}
        className={cn(
          "inline-flex items-center tabular-nums font-medium",
          dir === "up" ? UP_TEXT : dir === "down" ? DOWN_TEXT : "text-muted-foreground",
        )}
      >
        <Icon className="size-3" />
        {text}
      </span>
    );
  }
  const palette =
    dir === "up"
      ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-900"
      : dir === "down"
        ? "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-400 dark:border-red-900"
        : "bg-muted text-muted-foreground border-border";
  return (
    <span
      title={title}
      data-delta={dir}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full border font-medium tabular-nums",
        large ? "px-2 py-0.5 text-sm" : "px-1.5 py-0.5 text-[11px]",
        palette,
      )}
    >
      <Icon className={large ? "size-4" : "size-3"} />
      {text}
    </span>
  );
}

/** A short sample of a chart line, for keys: solid = on screen, dotted = the comparison. */
function LineKey({ dotted = false, color = "currentColor" }: { dotted?: boolean; color?: string }) {
  return (
    <svg width="18" height="6" viewBox="0 0 18 6" aria-hidden className="shrink-0">
      <line
        x1="1"
        y1="3"
        x2="17"
        y2="3"
        stroke={color}
        strokeWidth={dotted ? 1.75 : 2}
        strokeLinecap="round"
        strokeDasharray={dotted ? "1 4" : undefined}
      />
    </svg>
  );
}

/**
 * The card's headline, above every view (the table too): the total for the
 * range on screen, whether it is up or down, and exactly which dates it is
 * being measured against.
 */
export function CompareSummary({
  total,
  unit,
  range,
  compare,
  compareTotal,
  status,
  note,
  formatValue,
}: {
  total: number;
  /** What the number counts: "posts", "views". */
  unit: string;
  /** Dates on screen: "Sep 6 – Dec 3, 2026". */
  range: string;
  compare: ChartCompare | null;
  compareTotal?: SeriesCompare;
  /** "off": no comparison picked. "loading" / "failed": picked, not here. */
  status: "ready" | "loading" | "failed" | "off";
  /** A caveat shown under the headline while comparing. */
  note?: string;
  formatValue: (v: number) => string;
}) {
  const num = (v: number) => headline(v, formatValue);
  const exact = (v: number) => (v === 0 ? "0" : formatValue(v));
  const delta = compare ? seriesDelta({ total, compare: compareTotal }) : null;
  const before = beforeTotal({ compare: compareTotal });
  return (
    <div
      data-testid="compare-summary"
      className="flex flex-wrap items-end justify-between gap-x-8 gap-y-2 border-b border-border px-4 py-3 sm:px-5"
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span
            className="text-2xl font-semibold leading-none tabular-nums text-foreground"
            title={exact(total)}
          >
            {num(total)}
          </span>
          <span className="text-sm text-muted-foreground">{unit}</span>
          <DeltaBadge delta={delta} large />
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">
          {compare ? (
            delta || before ? (
              <>
                {/* Part of the range left out: say both sides of what was compared. */}
                {compareTotal?.basis && (
                  <span className="font-medium tabular-nums text-foreground">
                    {num(compareTotal.basis.now)}{" "}
                  </span>
                )}
                vs{" "}
                <span className="font-medium tabular-nums text-foreground" title={exact(before)}>
                  {num(before)}
                </span>{" "}
                {compare.basisNote ?? `in the ${compare.name}`}
              </>
            ) : (
              <>Nothing in the {compare.name} to compare with</>
            )
          ) : status === "loading" ? (
            "Loading the comparison…"
          ) : status === "failed" ? (
            "The comparison didn't load. Change a filter to try again."
          ) : (
            "Not compared. Pick a range under Compare to."
          )}
        </p>
        {compare && note && <p className="mt-0.5 text-[11px] text-muted-foreground/80">{note}</p>}
      </div>
      <dl className="grid grid-cols-[auto_auto_auto] items-center gap-x-2 gap-y-0.5 text-xs">
        <dt className="text-foreground">
          <LineKey />
        </dt>
        <dd className="font-medium tabular-nums text-foreground">{range}</dd>
        <dd className="text-muted-foreground">on screen</dd>
        {compare && (
          <>
            <dt className="text-muted-foreground">
              <LineKey dotted />
            </dt>
            <dd className="font-medium tabular-nums text-foreground" data-testid="compare-range">
              {compare.range}
            </dd>
            <dd className="text-muted-foreground">{compare.name}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

function deltaTitle(
  s: ChartSeries,
  compare: ChartCompare,
  formatValue: (v: number) => string,
): string {
  const num = (v: number) => (v === 0 ? "0" : formatValue(v));
  const now = s.compare?.basis?.now ?? s.total;
  return `${num(now)} vs ${num(beforeTotal(s))} ${compare.basisNote ?? `in the ${compare.name}`} (${compare.range})`;
}

// ── Lines + stacked bars ──────────────────────────────────────────────────
// One plot, a legend above it that doubles as a show/hide toggle per series.

function SeriesChart({
  view,
  series,
  periods,
  partialIndex,
  periodTotals,
  totalSeries,
  compare,
  formatValue,
  periodHref,
  seriesHref,
  topPost,
}: PeriodChartProps) {
  const router = useRouter();
  const lines = view === "lines";
  // Stacked: the segment under the pointer. Its click opens just its posts.
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  // Set by a segment's click so the chart-wide click that follows it (the
  // same event, bubbling) doesn't also open the whole period.
  const segmentOpened = useRef(false);
  // Off by default: the total dwarfs every series and flattens them.
  const [showTotal, setShowTotal] = useState(false);
  const totalLine = lines && showTotal ? totalSeries : undefined;
  const [hiddenKeys, setHidden] = useState<Set<string>>(() => new Set());
  // The legend entry being pointed at: its line stands out, with its dotted twin.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  // Toggles outlive a filter change; ignore keys that left the series, and
  // never let a new series set start fully hidden.
  const hidden = useMemo(() => {
    const live = new Set(series.filter((s) => hiddenKeys.has(s.key)).map((s) => s.key));
    return live.size >= series.length ? new Set<string>() : live;
  }, [hiddenKeys, series]);
  const visible = series.filter((s) => !hidden.has(s.key));
  const focus =
    focusKey && (focusKey === totalLine?.key || visible.some((s) => s.key === focusKey))
      ? focusKey
      : null;
  const compareAll = visible.length <= COMPARE_ALL_UP_TO;
  const drawsCompare = (key: string) =>
    Boolean(compare) && (focus ? focus === key : compareAll || key === totalLine?.key);

  // Recharts reads dataKey as a property path, so series are keyed by index
  // (`s0`, `s0p`, `s0c`) rather than by label — labels carry dots and "@".
  // `sNp` holds only the last complete point + the partial one, so the
  // in-progress stretch can be drawn as its own faded segment. `sNc` is the
  // comparison range, placed by position.
  const rows = useMemo(
    () =>
      periods.map((p, i) => {
        const row: Record<string, number | string | null> = { label: p.label, i };
        let compareSum: number | null = null;
        series.forEach((s, n) => {
          const v = s.values[i] ?? 0;
          row[`s${n}`] = partialIndex === i && lines ? null : v;
          if (partialIndex !== null) {
            row[`s${n}p`] = i >= partialIndex - 1 ? v : null;
          }
          const c = s.compare?.values[i];
          row[`s${n}c`] = c ?? null;
          if (c !== undefined && !hidden.has(s.key)) compareSum = (compareSum ?? 0) + c;
        });
        // Stacked: the dotted line is what the bars on screen added up to
        // back then, so it tracks the legend toggles.
        row.c = compareSum;
        if (totalSeries) {
          const v = totalSeries.values[i] ?? 0;
          row.t = partialIndex === i ? null : v;
          if (partialIndex !== null) row.tp = i >= partialIndex - 1 ? v : null;
          row.tc = totalSeries.compare?.values[i] ?? null;
        }
        return row;
      }),
    [periods, series, partialIndex, lines, totalSeries, hidden],
  );

  const toggle = (key: string) =>
    setHidden(() => {
      const next = new Set(hidden);
      if (next.has(key)) next.delete(key);
      // Never hide the last one — an empty plot reads as "no data".
      else if (next.size < series.length - 1) next.add(key);
      return next;
    });

  const tooltip = (
    <Tooltip
      cursor={
        lines
          ? { stroke: "var(--muted-foreground)", strokeWidth: 1, strokeDasharray: "3 3" }
          : { fill: "var(--accent)", opacity: 0.5 }
      }
      isAnimationActive={false}
      content={({ active, payload }) => {
        const i = payload?.[0]?.payload?.i as number | undefined;
        if (!active || i === undefined) return null;
        const comparePeriod = compare?.periods[i];
        const shown = [...(totalLine ? [totalLine] : []), ...visible];
        const segment =
          !lines && hoverKey && seriesHref?.(hoverKey, i)
            ? series.find((s) => s.key === hoverKey)
            : undefined;
        return (
          <ChartTooltip
            period={periods[i]}
            partial={i === partialIndex}
            comparePeriod={comparePeriod}
            entries={shown.map((s) => ({
              key: s.key,
              label: s.label,
              color: s.color,
              value: s.values[i] ?? 0,
              before: comparePeriod ? (s.compare?.values[i] ?? 0) : undefined,
            }))}
            total={periodTotals?.[i]}
            opensPosts={Boolean(periodHref?.(i))}
            opensSeries={segment?.label}
            activeKey={segment?.key}
            top={topPost?.(i) ?? null}
            totalBefore={
              comparePeriod && periodTotals ? (totalSeries?.compare?.values[i] ?? 0) : undefined
            }
            formatValue={formatValue}
          />
        );
      }}
    />
  );

  const ticks = useMemo(() => axisTicks(periods, 7), [periods]);
  const tickText = useMemo(() => new Map(ticks.map((t) => [t.label, t.text])), [ticks]);
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--border)" />
      <XAxis
        dataKey="label"
        tickLine={false}
        axisLine={{ stroke: "var(--border)" }}
        tick={AXIS_TICK}
        ticks={ticks.map((t) => t.label)}
        interval="preserveStartEnd"
        minTickGap={12}
        dy={6}
        height={30}
        tickFormatter={(label: string) => tickText.get(label) ?? label}
      />
      <YAxis
        tickLine={false}
        axisLine={false}
        tick={AXIS_TICK}
        width={44}
        allowDecimals={false}
        tickFormatter={(v: number) => compact.format(v)}
      />
    </>
  );

  const dim = (key: string) => (focus && focus !== key ? 0.15 : 1);
  // The still-filling period: the line carries on, faded, to a hollow dot.
  const partialDot = (color: string, opacity: number) =>
    function PartialDot(p: { cx?: number; cy?: number; index?: number }) {
      if (p.index !== partialIndex || p.cx == null || p.cy == null) return <g key={p.index} />;
      return (
        <circle
          key={p.index}
          cx={p.cx}
          cy={p.cy}
          r={3}
          fill="var(--card)"
          stroke={color}
          strokeWidth={1.5}
          strokeOpacity={opacity}
        />
      );
    };
  const lineSet = (id: string, s: ChartSeries, width: number) => [
    drawsCompare(s.key) && (
      <Line
        key={`${id}c`}
        dataKey={`${id}c`}
        className="compare-line"
        stroke={s.color}
        {...COMPARE_LINE}
        dot={false}
        activeDot={false}
        isAnimationActive={false}
        connectNulls={false}
      />
    ),
    <Line
      key={id}
      dataKey={id}
      stroke={s.color}
      strokeWidth={width}
      strokeOpacity={dim(s.key)}
      dot={false}
      activeDot={{ r: 4, stroke: "var(--card)", strokeWidth: 2 }}
      isAnimationActive={false}
      connectNulls={false}
    />,
    partialIndex !== null && (
      <Line
        key={`${id}p`}
        dataKey={`${id}p`}
        stroke={s.color}
        strokeWidth={width}
        strokeOpacity={0.35 * dim(s.key)}
        dot={partialDot(s.color, dim(s.key))}
        activeDot={false}
        isAnimationActive={false}
      />
    ),
  ];

  const stackCompare = !lines && Boolean(compare);

  // A click anywhere over a period opens the posts behind it.
  const openPeriod = periodHref
    ? (state: unknown) => {
        if (segmentOpened.current) {
          segmentOpened.current = false;
          return;
        }
        const i = periodIndexFromChartClick(state, periods.length);
        const href = i === null ? null : periodHref(i);
        if (!href) return;
        trackUsage(`dashboard:chart:open:${view}`);
        router.push(href);
      }
    : undefined;
  const clickable = periodHref ? "cursor-pointer" : undefined;
  // A click on one segment opens only that series' posts for the period.
  const openSegment = (key: string, i: number) => {
    const href = seriesHref?.(key, i);
    if (!href) return;
    segmentOpened.current = true;
    trackUsage("dashboard:chart:open:stacked-series");
    router.push(href);
  };

  return (
    <div className="px-3 sm:px-5 pt-4 pb-3">
      <Legend
        series={series}
        hidden={hidden}
        onToggle={toggle}
        onFocus={lines ? setFocusKey : undefined}
        compare={compare ?? null}
        formatValue={formatValue}
        total={
          totalSeries && {
            series: totalSeries,
            // Stacked bars already add up to the total — no line to toggle.
            on: lines ? showTotal : null,
            onToggle: () => setShowTotal((v) => !v),
          }
        }
      />
      <div style={{ height: CHART_HEIGHT }} className="mt-3 -ml-2">
        <ResponsiveContainer width="100%" height="100%">
          {lines ? (
            <LineChart
              data={rows}
              margin={{ top: 8, right: 28, bottom: 0, left: 0 }}
              onClick={openPeriod}
              className={clickable}
            >
              {axes}
              {tooltip}
              {totalLine && lineSet("t", totalLine, 2.5)}
              {series.flatMap((s, n) => (hidden.has(s.key) ? [] : lineSet(`s${n}`, s, 2)))}
            </LineChart>
          ) : (
            <ComposedChart
              data={rows}
              margin={{ top: 8, right: 28, bottom: 0, left: 0 }}
              barCategoryGap="22%"
              onClick={openPeriod}
              className={clickable}
            >
              {axes}
              {tooltip}
              {series.map((s, n) => {
                if (hidden.has(s.key)) return null;
                const isTop = s.key === visible[visible.length - 1]?.key;
                return (
                  <Bar
                    key={`s${n}`}
                    dataKey={`s${n}`}
                    stackId="a"
                    fill={s.color}
                    // The 2px card-coloured stroke is the gap between segments.
                    stroke="var(--card)"
                    strokeWidth={2}
                    radius={isTop ? [4, 4, 0, 0] : 0}
                    isAnimationActive={false}
                    onClick={(_: unknown, i: number) => openSegment(s.key, i)}
                    onMouseEnter={() => setHoverKey(s.key)}
                    onMouseLeave={() => setHoverKey(null)}
                  >
                    {rows.map((_, i) => (
                      <Cell key={i} fillOpacity={i === partialIndex ? 0.4 : 1} />
                    ))}
                  </Bar>
                );
              })}
              {stackCompare && (
                <Line
                  dataKey="c"
                  className="compare-line"
                  stroke="var(--foreground)"
                  {...COMPARE_LINE}
                  strokeWidth={2}
                  strokeOpacity={0.9}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
              )}
            </ComposedChart>
          )}
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-muted-foreground">
        {compare && (
          <span className="inline-flex items-center gap-1.5">
            <LineKey dotted />
            {lines
              ? compareAll
                ? `Dotted: the ${compare.name}, ${compare.range}.`
                : `Point at a name above for its dotted line: the ${compare.name}, ${compare.range}.`
              : `Dotted: the total for the ${compare.name}, ${compare.range}.`}
          </span>
        )}
        {partialIndex !== null && (
          <span>
            Faded: {inProgressName(periods[partialIndex])} is still in progress
            {compare ? ", compared with the same days back then." : "."}
          </span>
        )}
      </div>
    </div>
  );
}

function Legend({
  series,
  hidden,
  onToggle,
  onFocus,
  compare,
  formatValue,
  total,
}: {
  series: ChartSeries[];
  hidden: Set<string>;
  onToggle: (key: string) => void;
  /** Pointing at an entry spotlights its line (Lines only). */
  onFocus?: (key: string | null) => void;
  compare: ChartCompare | null;
  formatValue: (v: number) => string;
  /** `on: null` = show the number only (nothing to toggle). */
  total?: { series: ChartSeries; on: boolean | null; onToggle: () => void };
}) {
  const focusProps = (key: string) =>
    onFocus
      ? {
          onMouseEnter: () => onFocus(key),
          onMouseLeave: () => onFocus(null),
          onFocus: () => onFocus(key),
          onBlur: () => onFocus(null),
        }
      : {};
  const delta = (s: ChartSeries) =>
    compare && (
      <DeltaBadge
        variant="text"
        delta={seriesDelta(s)}
        title={deltaTitle(s, compare, formatValue)}
      />
    );
  return (
    <div className="flex flex-wrap gap-x-1 gap-y-1">
      {total && (
        <button
          type="button"
          onClick={total.on === null ? undefined : total.onToggle}
          disabled={total.on === null}
          aria-pressed={total.on ?? undefined}
          title={total.on === null ? undefined : total.on ? "Hide the total line" : "Plot the total line"}
          {...(total.on ? focusProps(total.series.key) : {})}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs transition-colors",
            total.on !== null && "hover:bg-accent",
            total.on && "bg-accent",
          )}
        >
          {total.on !== null && (
            <span
              className="size-2.5 rounded-[3px] shrink-0"
              style={{
                background: total.on ? total.series.color : "transparent",
                boxShadow: `inset 0 0 0 1.5px ${total.series.color}`,
              }}
            />
          )}
          <span className="font-semibold text-foreground">{total.series.label}</span>
          <span className="tabular-nums font-semibold text-foreground">
            {formatValue(total.series.total)}
          </span>
          {delta(total.series)}
        </button>
      )}
      {series.map((s) => {
        const off = hidden.has(s.key);
        return (
          <button
            key={s.key}
            type="button"
            onClick={() => onToggle(s.key)}
            aria-pressed={!off}
            title={off ? `Show ${s.label}` : `Hide ${s.label}`}
            {...(off ? {} : focusProps(s.key))}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-accent",
              off && "opacity-40",
            )}
          >
            <span
              className="size-2.5 rounded-[3px] shrink-0"
              style={{ background: off ? "transparent" : s.color, boxShadow: `inset 0 0 0 1.5px ${s.color}` }}
            />
            {s.icon}
            <span className="font-medium text-foreground">{s.label}</span>
            <span className="tabular-nums text-muted-foreground">{formatValue(s.total)}</span>
            {delta(s)}
          </button>
        );
      })}
    </div>
  );
}

function ChartTooltip({
  period,
  partial,
  comparePeriod,
  entries,
  total,
  totalBefore,
  formatValue,
  opensPosts = false,
  opensSeries,
  activeKey,
  top,
}: {
  period: Period;
  partial: boolean;
  /** The comparison period at the same position; adds a "before" column. */
  comparePeriod?: Period;
  entries: { key: string; label: string; color: string; value: number; before?: number }[];
  total?: number;
  totalBefore?: number;
  formatValue: (v: number) => string;
  /** Clicking the period opens its posts: say so, quietly, at the foot. */
  opensPosts?: boolean;
  /** The pointer is on one series' segment, and a click opens just its posts. */
  opensSeries?: string;
  /** The entry the pointer is on: drawn stronger. */
  activeKey?: string;
  /** The period's most-viewed post. */
  top?: PeriodTopPost | null;
}) {
  const sorted = [...entries].sort((a, b) => b.value - a.value);
  const cols = comparePeriod ? "grid-cols-[1fr_auto_auto]" : "grid-cols-[1fr_auto]";
  const before = (v: number | undefined) =>
    comparePeriod && (
      <span className="min-w-[3ch] text-right tabular-nums text-muted-foreground">
        {formatValue(v ?? 0)}
      </span>
    );
  return (
    <div className="min-w-[220px] rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-lg">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-semibold text-foreground">{periodDates(period)}</span>
        {partial && <span className="text-[10px] text-muted-foreground">so far</span>}
      </div>
      {comparePeriod && (
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <LineKey dotted />
          vs {periodDates(comparePeriod)}
        </div>
      )}
      <div className={cn("mt-1.5 grid items-center gap-x-3 gap-y-0.5", cols)}>
        {comparePeriod && (
          <>
            <span />
            <span className="text-right text-[10px] uppercase tracking-wide text-muted-foreground">
              Now
            </span>
            <span className="text-right text-[10px] uppercase tracking-wide text-muted-foreground">
              Before
            </span>
          </>
        )}
        {sorted.map((e) => (
          <div key={e.key} className="contents">
            <span className="flex min-w-0 items-center gap-2">
              <span className="size-2 rounded-[2px] shrink-0" style={{ background: e.color }} />
              <span
                className={cn(
                  "truncate",
                  e.key === activeKey ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {e.label}
              </span>
            </span>
            <span className="text-right tabular-nums font-medium text-foreground">
              {formatValue(e.value)}
            </span>
            {before(e.before)}
          </div>
        ))}
        {total !== undefined && (
          <div className="contents">
            <span className="col-span-full my-1 border-t border-border" />
            <span className="text-muted-foreground">Total</span>
            <span className="text-right tabular-nums font-semibold text-foreground">
              {formatValue(total)}
            </span>
            {comparePeriod && (
              <span className="text-right tabular-nums text-muted-foreground">
                {formatValue(totalBefore ?? 0)}
              </span>
            )}
          </div>
        )}
      </div>
      {total !== undefined && comparePeriod && (
        <div className="mt-1 flex justify-end">
          <DeltaBadge variant="text" delta={compareDelta(total, totalBefore)} />
        </div>
      )}
      {top && (
        // w-0 min-w-full: as wide as the numbers above make the tooltip, never
        // wider, so a long caption wraps instead of pushing it off a phone.
        <div className="mt-1.5 w-0 min-w-full border-t border-border pt-1.5" data-testid="chart-top-post">
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Most viewed</div>
          <div className="line-clamp-2 text-foreground">{top.title}</div>
          <div className="text-[11px] tabular-nums text-muted-foreground">
            {top.handle && `@${top.handle} · `}
            {top.viewsEstimated ? "~" : ""}
            {top.views.toLocaleString()} views{top.viewsEstimated && ", estimated from likes"}
          </div>
        </div>
      )}
      {opensSeries ? (
        <div className="mt-1.5 text-[10px] text-muted-foreground">
          Click to see the {opensSeries} posts
        </div>
      ) : (
        opensPosts && (
          <div className="mt-1.5 text-[10px] text-muted-foreground">Click to see these posts</div>
        )
      )}
    </div>
  );
}

// ── Small multiples ───────────────────────────────────────────────────────
// One tile per series, each on its own scale so a small brand's trend is as
// readable as a big one's. Biggest first; the chip answers "up or down
// against the comparison range?", and the dotted line shows where.

function SmallMultiples({
  series,
  periods,
  partialIndex,
  totalSeries,
  compare,
  formatValue,
  periodHref,
  seriesHref,
}: PeriodChartProps) {
  // The combined tile leads, then biggest first.
  const tiles = useMemo(
    () => [
      ...(totalSeries && series.length > 1 ? [totalSeries] : []),
      ...[...series].sort((a, b) => b.total - a.total),
    ],
    [series, totalSeries],
  );
  const ticks = useMemo(() => axisTicks(periods, 3), [periods]);
  return (
    <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 sm:p-5 lg:grid-cols-3 xl:grid-cols-4">
      {tiles.map((s) => (
        <MultipleTile
          key={s.key}
          series={s}
          periods={periods}
          ticks={ticks}
          partialIndex={partialIndex}
          compare={compare ?? null}
          formatValue={formatValue}
          href={
            periodHref || seriesHref
              ? (i) =>
                  s.key === totalSeries?.key
                    ? (periodHref?.(i) ?? null)
                    : (seriesHref?.(s.key, i) ?? null)
              : undefined
          }
        />
      ))}
    </div>
  );
}

function MultipleTile({
  series,
  periods,
  ticks,
  partialIndex,
  compare,
  formatValue,
  href,
}: {
  series: ChartSeries;
  periods: Period[];
  ticks: { label: string; text: string }[];
  partialIndex: number | null;
  compare: ChartCompare | null;
  formatValue: (v: number) => string;
  /** Where clicking a period on this tile goes: this series' posts in it. */
  href?: (i: number) => string | null;
}) {
  const router = useRouter();
  const open = (state: unknown) => {
    const i = periodIndexFromChartClick(state, periods.length);
    const to = i === null ? null : (href?.(i) ?? null);
    if (!to) return;
    trackUsage("dashboard:chart:open:multiples");
    router.push(to);
  };
  const num = (v: number) => (v === 0 ? "0" : formatValue(v));
  const big = (v: number) => headline(v, formatValue);
  const delta = compare ? seriesDelta(series) : null;
  const rows = periods.map((p, i) => {
    const v = series.values[i] ?? 0;
    return {
      label: p.label,
      i,
      v: partialIndex === i ? null : v,
      p: partialIndex !== null && i >= partialIndex - 1 ? v : null,
      c: compare ? (series.compare?.values[i] ?? null) : null,
    };
  });
  // Both lines share the tile's scale, so the gap between them is real.
  const peak = Math.max(0, ...series.values, ...(compare ? (series.compare?.values ?? []) : []));
  const tickText = new Map(ticks.map((t) => [t.label, t.text]));
  const firstTick = ticks[0]?.label;
  const lastTick = ticks[ticks.length - 1]?.label;
  return (
    <div className="rounded-md border border-border/70 px-3 pt-2.5 pb-1.5" data-testid="chart-tile">
      <div className="flex items-center gap-2">
        {series.icon}
        <span className="truncate text-sm font-semibold text-foreground">{series.label}</span>
        <span className="ml-auto shrink-0">
          <DeltaBadge
            delta={delta}
            title={compare ? deltaTitle(series, compare, formatValue) : undefined}
          />
        </span>
      </div>
      <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
        <span
          className="text-lg font-semibold leading-none text-foreground"
          title={num(series.total)}
        >
          {big(series.total)}
        </span>
        {compare ? (
          <span
            className="text-[11px] text-muted-foreground"
            title={deltaTitle(series, compare, formatValue)}
          >
            vs {big(beforeTotal(series))}
          </span>
        ) : (
          <span className="text-[11px] text-muted-foreground">total</span>
        )}
      </div>
      <div className="h-28 -ml-1 mt-1.5">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={rows}
            margin={{ top: 6, right: 6, bottom: 0, left: 0 }}
            onClick={href ? open : undefined}
            className={href ? "cursor-pointer" : undefined}
          >
            <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.6} />
            <YAxis
              domain={[0, peak || 1]}
              ticks={peak > 0 ? [0, peak] : [0]}
              tickLine={false}
              axisLine={false}
              tick={{ ...AXIS_TICK, fontSize: 10 }}
              width={34}
              tickFormatter={(v: number) => compact.format(v)}
            />
            <XAxis
              dataKey="label"
              ticks={ticks.map((t) => t.label)}
              interval={0}
              tickLine={false}
              axisLine={{ stroke: "var(--border)" }}
              height={20}
              tick={(p: { x?: number | string; y?: number | string; payload?: { value?: string } }) => {
                const label = p.payload?.value ?? "";
                return (
                  <text
                    key={label}
                    x={p.x}
                    y={Number(p.y) + 10}
                    fontSize={10}
                    fill="var(--muted-foreground)"
                    // Edge labels grow inward so they never clip the tile.
                    textAnchor={
                      label === firstTick && label !== lastTick
                        ? "start"
                        : label === lastTick && label !== firstTick
                          ? "end"
                          : "middle"
                    }
                  >
                    {tickText.get(label) ?? label}
                  </text>
                );
              }}
            />
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1, strokeDasharray: "3 3" }}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const i = payload?.[0]?.payload?.i as number | undefined;
                if (!active || i === undefined) return null;
                const before = compare?.periods[i];
                const now = series.values[i] ?? 0;
                const then = series.compare?.values[i] ?? 0;
                return (
                  <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-[11px] shadow-md">
                    <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-0.5">
                      <span style={{ color: series.color }}>
                        <LineKey />
                      </span>
                      <span className="text-muted-foreground">
                        {periodDates(periods[i])}
                        {i === partialIndex && " · so far"}
                      </span>
                      <span className="text-right font-semibold tabular-nums text-foreground">
                        {num(now)}
                      </span>
                      {before && (
                        <>
                          <span style={{ color: series.color }}>
                            <LineKey dotted />
                          </span>
                          <span className="text-muted-foreground">{periodDates(before)}</span>
                          <span className="text-right tabular-nums text-muted-foreground">
                            {num(then)}
                          </span>
                        </>
                      )}
                    </div>
                    {before && (
                      <div className="mt-0.5 flex justify-end">
                        <DeltaBadge variant="text" delta={compareDelta(now, then)} />
                      </div>
                    )}
                    {href?.(i) && (
                      <div className="mt-0.5 text-[10px] text-muted-foreground">
                        Click to see these posts
                      </div>
                    )}
                  </div>
                );
              }}
            />
            {compare && (
              <Line
                dataKey="c"
                className="compare-line"
                stroke={series.color}
                {...COMPARE_LINE}
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            )}
            <Line
              dataKey="v"
              stroke={series.color}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 3.5, stroke: "var(--card)", strokeWidth: 2 }}
              isAnimationActive={false}
            />
            {partialIndex !== null && (
              <Line
                dataKey="p"
                stroke={series.color}
                strokeWidth={2}
                strokeOpacity={0.35}
                dot={(p: { cx?: number; cy?: number; index?: number }) =>
                  p.index === partialIndex && p.cx != null && p.cy != null ? (
                    <circle
                      key={p.index}
                      cx={p.cx}
                      cy={p.cy}
                      r={2.5}
                      fill="var(--card)"
                      stroke={series.color}
                      strokeWidth={1.5}
                    />
                  ) : (
                    <g key={p.index} />
                  )
                }
                activeDot={false}
                isAnimationActive={false}
              />
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
