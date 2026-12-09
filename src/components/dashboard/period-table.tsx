"use client";

import { Fragment, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { format } from "date-fns";
import {
  ChartColumnStacked,
  ChartLine,
  ChevronRightIcon,
  LayoutGrid,
  Table2,
} from "lucide-react";
import type { MetricData, Period, PrimaryRowMeta } from "@/types";
import { AccountBadge } from "@/components/ui/account-badge";
import { PlatformIcon } from "@/components/ui/platform-icon";
import { AccountAvatar } from "@/components/ui/account-avatar";
import { BrandAvatar } from "@/components/ui/brand-avatar";
import { PLATFORM_META, POST_TYPE_SHORT_LABEL, toPlatform } from "@/lib/platforms";
import type { PostType } from "@/lib/platform-field-schemas";
import { cn } from "@/lib/utils";
import { trackUsage } from "@/lib/usage/track";
import { capSeries, inProgressIndex, openDayIndices } from "@/lib/period-chart";
import { formatDateRange } from "@/lib/report-compare";
import type { PeriodTopPost } from "@/lib/period-top-post";
import {
  CompareSummary,
  PeriodChart,
  formatPeriodRange,
  type ChartCompare,
  type ChartSeries,
  type ChartView,
} from "./period-chart";

type TableView = "table" | ChartView;

// Last-picked view, per browser (shared by every card on the page). The
// server snapshot is "table", so SSR and hydration agree before storage is read.
const VIEW_STORAGE_KEY = "hs:period-table-view";
const VIEWS: TableView[] = ["table", "lines", "multiples", "stacked"];
const viewListeners = new Set<() => void>();
function readView(): TableView {
  try {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY) as TableView | null;
    if (saved && VIEWS.includes(saved)) return saved;
  } catch {}
  return "table";
}
function subscribeView(listener: () => void) {
  viewListeners.add(listener);
  return () => {
    viewListeners.delete(listener);
  };
}
function setView(v: TableView) {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, v);
  } catch {}
  for (const l of viewListeners) l();
}

// What one "Per …" small-multiple tile stands for, by grouping.
const GROUP_NOUN: Record<GroupDim, string> = {
  brand: "brand",
  platform: "platform",
  account: "account",
  postType: "post type",
};

type CellFilter =
  | { kind: "platform"; platform: string }
  | { kind: "account"; accountId: string; postType: string | null }
  | { kind: "format"; format: string }
  | { kind: "postType"; postType: string }
  | { kind: "brand"; brandSlug: string }
  | null;

function buildContentUrl(
  brand: string,
  filter: CellFilter,
  startDate: string,
  endDate: string,
): string {
  const params = new URLSearchParams();
  // A "brand" group parent drills into that specific brand's content list
  // (rather than the current — possibly cross-brand — scope).
  const targetBrand = filter?.kind === "brand" ? filter.brandSlug : brand;
  if (filter?.kind === "platform") {
    params.set("platform", filter.platform);
  } else if (filter?.kind === "account") {
    params.set("accountId", filter.accountId);
    if (filter.postType) params.set("postType", filter.postType);
  } else if (filter?.kind === "format") {
    params.set("format", filter.format);
  } else if (filter?.kind === "postType") {
    params.set("postType", filter.postType);
  }
  params.set("startDate", startDate);
  params.set("endDate", endDate);
  return `/${targetBrand}/content?${params.toString()}`;
}

type MetricKey = "production" | "views" | "clicks" | "leads" | "viewsPerPost";

/** What each metric's headline number counts. */
const METRIC_UNIT: Record<MetricKey, string> = {
  production: "posts",
  views: "views",
  clicks: "clicks",
  leads: "leads",
  viewsPerPost: "views per post",
};

/** The same report over an earlier date range, for "Compare to". Its rows
 *  are matched to this table's by group (platform / account / …), not by
 *  row label: a label can differ between two ranges. */
export interface PeriodTableCompare {
  periods: Period[];
  metrics: Record<string, MetricData>;
  rowMeta?: Record<string, PrimaryRowMeta>;
  /** In words: "previous 13 weeks". */
  name: string;
}

/** The group a row belongs to under a Group by, or null (→ its own row). */
function groupKeyOf(meta: PrimaryRowMeta, groupBy: GroupDim): string | null {
  switch (groupBy) {
    case "brand":
      return meta.brandSlug;
    case "account":
      return meta.accountId;
    case "postType":
      return meta.postType;
    case "platform":
    default:
      return meta.platform;
  }
}

type Metrics = Record<string, MetricData>;

/** One period's value for a set of rows. Views per post is a weighted
 *  average via the underlying production / views sums, so it stays
 *  meaningful across rows. */
function sumPeriod(m: Metrics, rows: string[], periodLabel: string, which: MetricKey): number {
  if (which === "viewsPerPost") {
    let prod = 0;
    let views = 0;
    for (const r of rows) {
      prod += m["production"]?.[r]?.[periodLabel] || 0;
      views += m["views"]?.[r]?.[periodLabel] || 0;
    }
    return prod > 0 ? Math.round(views / prod) : 0;
  }
  return rows.reduce((sum, r) => sum + (m[which]?.[r]?.[periodLabel] || 0), 0);
}

/** The whole range's value for a set of rows (same averaging rule). */
function sumRange(m: Metrics, rows: string[], which: MetricKey): number {
  const all = (data: MetricData | undefined, r: string) =>
    Object.values(data?.[r] || {}).reduce((a, b) => a + b, 0);
  if (which === "viewsPerPost") {
    let prod = 0;
    let views = 0;
    for (const r of rows) {
      prod += all(m["production"], r);
      views += all(m["views"], r);
    }
    return prod > 0 ? Math.round(views / prod) : 0;
  }
  return rows.reduce((sum, r) => sum + all(m[which], r), 0);
}

interface PeriodTableProps {
  title: string;
  description: string;
  periods: Period[];
  metrics: Record<string, MetricData>;
  tabs: { key: MetricKey; label: string }[];
  brand?: string;
  filterKey?: "platform" | "format";
  /** Optional per-row metadata. When present (together with `groupBy`) the
   *  primary table groups rows by the chosen dimension and renders
   *  collapsible parent rows with summed totals. Expand a parent to fan out
   *  its children. Passed through as-is by the format-scoped tables (which
   *  don't have account metadata) — the fallback branch renders the legacy
   *  flat list. */
  rowMeta?: Record<string, PrimaryRowMeta>;
  /** Dimension to bucket the primary rows by. Defaults to "platform" when
   *  `rowMeta` is present but no explicit value is passed. */
  groupBy?: GroupDim;
  /** The comparison range, once loaded. Charts draw it dotted and every
   *  view's headline says the change against it. */
  compare?: PeriodTableCompare | null;
  /** Why `compare` is missing: not picked ("off"), on its way, or failed.
   *  Leave unset on cards that don't offer a comparison (no headline). */
  compareStatus?: "ready" | "loading" | "failed" | "off";
  /** Each period's most-viewed post, by period label: the chart tooltip names it. */
  topPosts?: Record<string, PeriodTopPost>;
}

/** How the primary breakdown table buckets its per-(account, post_type) rows
 *  into collapsible parents. */
export type GroupDim = "platform" | "brand" | "account" | "postType";

/** Full, self-describing label for a post type (e.g. "Instagram Reel",
 *  "YouTube Short") — used as a group-parent label when grouping by post
 *  type. Composed from the platform label + the short post-type label. */
function postTypeGroupLabel(meta: PrimaryRowMeta): string {
  const platform = toPlatform(meta.platform);
  const platformLabel = PLATFORM_META[platform].label;
  const short = meta.postType
    ? POST_TYPE_SHORT_LABEL[meta.postType as PostType] ?? meta.postType
    : null;
  return short ? `${platformLabel} ${short}` : platformLabel;
}

function formatValue(value: number): string {
  return value === 0 ? "-" : value.toLocaleString();
}

export function PeriodTable({
  title,
  description,
  periods,
  metrics,
  tabs,
  brand,
  filterKey = "platform",
  rowMeta,
  groupBy = "platform",
  compare = null,
  compareStatus,
  topPosts,
}: PeriodTableProps) {
  const [activeTab, setActiveTab] = useState<MetricKey>(tabs[0].key);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const view = useSyncExternalStore(subscribeView, readView, () => "table" as const);
  const rangeStart = periods[0]?.start ?? "";
  const rangeEnd = periods[periods.length - 1]?.end ?? "";
  const linkable = Boolean(brand);

  const cellContent = (
    displayValue: string,
    value: number,
    filter: CellFilter,
    periodStart: string,
    periodEnd: string,
  ) => {
    if (!linkable || value === 0) return displayValue;
    return (
      <Link
        href={buildContentUrl(brand!, filter, periodStart, periodEnd)}
        className="hover:underline"
      >
        {displayValue}
      </Link>
    );
  };

  const data = metrics[activeTab] || {};
  const rows = Object.keys(data).sort();

  // Grouping: when rowMeta is supplied, bucket rows by the selected dimension
  // so the UI can render collapsible parents. Rows whose meta lacks the
  // grouping key (e.g. no post_type when grouping by post type) go into a
  // "Misc" bucket rendered flat at the bottom.
  const groups = useMemo(() => {
    if (!rowMeta) return null;
    const groupKeyFor = (meta: PrimaryRowMeta) => groupKeyOf(meta, groupBy);
    const labelFor = (meta: PrimaryRowMeta): string => {
      switch (groupBy) {
        case "brand":
          return meta.brandLabel ?? meta.brandSlug ?? "—";
        case "account":
          return `@${meta.handle}`;
        case "postType":
          return postTypeGroupLabel(meta);
        case "platform":
        default:
          return PLATFORM_META[toPlatform(meta.platform)].label;
      }
    };
    const byKey = new Map<
      string,
      { key: string; label: string; meta: PrimaryRowMeta; rows: string[] }
    >();
    const misc: string[] = [];
    for (const row of rows) {
      const meta = rowMeta[row];
      const key = meta ? groupKeyFor(meta) : null;
      if (!meta || !key) {
        misc.push(row);
        continue;
      }
      if (!byKey.has(key)) {
        byKey.set(key, { key, label: labelFor(meta), meta, rows: [] });
      }
      byKey.get(key)!.rows.push(row);
    }
    // Stable order: parents alphabetically by label, then children by row label.
    const sortedGroups = Array.from(byKey.values()).sort((a, b) =>
      a.label.localeCompare(b.label)
    );
    for (const g of sortedGroups) g.rows.sort();
    return { groups: sortedGroups, misc: misc.sort() };
  }, [rowMeta, rows, groupBy]);

  // Per-row totals (reused by flat + grouped renders).
  const rowTotals: Record<string, number> = {};
  rows.forEach((row) => {
    if (activeTab === "viewsPerPost") {
      const prodData = metrics["production"]?.[row] || {};
      const viewsData = metrics["views"]?.[row] || {};
      const totalProd = Object.values(prodData).reduce((a, b) => a + b, 0);
      const totalViews = Object.values(viewsData).reduce((a, b) => a + b, 0);
      rowTotals[row] = totalProd > 0 ? Math.round(totalViews / totalProd) : 0;
    } else {
      rowTotals[row] = Object.values(data[row] || {}).reduce((a, b) => a + b, 0);
    }
  });

  // Group-level aggregation for the grouped render and the charts.
  const sumPeriodForRows = (childRows: string[], periodLabel: string, which: MetricKey) =>
    sumPeriod(metrics, childRows, periodLabel, which);
  const sumRangeForRows = (childRows: string[], which: MetricKey) =>
    sumRange(metrics, childRows, which);

  const periodTotals: Record<string, number> = {};
  periods.forEach((p) => {
    if (activeTab === "viewsPerPost") {
      const totalProd = rows.reduce(
        (sum, row) => sum + (metrics["production"]?.[row]?.[p.label] || 0), 0
      );
      const totalViews = rows.reduce(
        (sum, row) => sum + (metrics["views"]?.[row]?.[p.label] || 0), 0
      );
      periodTotals[p.label] = totalProd > 0 ? Math.round(totalViews / totalProd) : 0;
    } else {
      periodTotals[p.label] = rows.reduce(
        (sum, row) => sum + (data[row]?.[p.label] || 0), 0
      );
    }
  });

  let grandTotal: number;
  if (activeTab === "viewsPerPost") {
    const totalProd = rows.reduce((sum, row) => {
      const prodData = metrics["production"]?.[row] || {};
      return sum + Object.values(prodData).reduce((a, b) => a + b, 0);
    }, 0);
    const totalViews = rows.reduce((sum, row) => {
      const viewsData = metrics["views"]?.[row] || {};
      return sum + Object.values(viewsData).reduce((a, b) => a + b, 0);
    }, 0);
    grandTotal = totalProd > 0 ? Math.round(totalViews / totalProd) : 0;
  } else {
    grandTotal = Object.values(rowTotals).reduce((a, b) => a + b, 0);
  }

  function toggleGroup(key: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // Render helpers — a platform parent row and a per-account child row.
  // Both live alongside the legacy flat render so format-scoped tables
  // (no rowMeta) keep their current shape.
  const renderChildRow = (row: string) => (
    <tr
      key={row}
      className="border-b border-border/50 hover:bg-accent/20 transition-colors"
    >
      <td className="sticky left-0 bg-card pr-3 sm:pr-4 py-2 pl-10 sm:pl-14 text-xs sm:text-sm font-medium text-foreground z-10">
        {rowMeta?.[row] ? (
          // Build the label inline so we always show the post-type suffix
          // inside this grouped view — AccountBadge's default suppresses
          // it when the post_type equals the platform's default, which is
          // exactly the case that's ambiguous here ("@starter_story" sitting
          // next to "@starter_story · Post" with no Reel label).
          <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm whitespace-nowrap">
            <AccountAvatar
              avatarUrl={rowMeta[row].avatarUrl}
              platform={rowMeta[row].platform}
              handle={rowMeta[row].handle}
              size={20}
            />
            <span>
              @{rowMeta[row].handle}
              {rowMeta[row].postType ? (
                <span className="text-muted-foreground">
                  {" · "}
                  {POST_TYPE_SHORT_LABEL[rowMeta[row].postType as PostType] ??
                    rowMeta[row].postType}
                </span>
              ) : null}
            </span>
          </span>
        ) : (
          row
        )}
      </td>
      {periods.map((p) => {
        const value = data[row]?.[p.label] || 0;
        const display = formatValue(value);
        const meta = rowMeta?.[row];
        const filter: CellFilter = meta
          ? { kind: "account", accountId: meta.accountId, postType: meta.postType }
          : null;
        return (
          <td
            key={p.label}
            className={`px-2 py-2 text-center tabular-nums ${
              value === 0 ? "text-border" : "text-foreground"
            }`}
          >
            {cellContent(display, value, filter, p.start, p.end)}
          </td>
        );
      })}
      <td className="px-3 py-2 text-center font-semibold text-foreground bg-accent/30 tabular-nums">
        {cellContent(
          formatValue(rowTotals[row]),
          rowTotals[row],
          rowMeta?.[row]
            ? {
                kind: "account",
                accountId: rowMeta[row].accountId,
                postType: rowMeta[row].postType,
              }
            : null,
          rangeStart,
          rangeEnd,
        )}
      </td>
    </tr>
  );

  // Icon + click-through filter for a group parent, keyed off the grouping
  // dimension and a representative child's meta.
  const groupParentIcon = (meta: PrimaryRowMeta) => {
    switch (groupBy) {
      case "account":
        return (
          <AccountAvatar
            avatarUrl={meta.avatarUrl}
            platform={meta.platform}
            handle={meta.handle}
            size={18}
          />
        );
      case "postType":
      case "platform":
        return <PlatformIcon platform={meta.platform} size={14} />;
      case "brand":
        return (
          <BrandAvatar
            label={meta.brandLabel ?? meta.brandSlug ?? "—"}
            avatarUrl={meta.brandAvatarUrl}
            color={meta.brandColor}
            size={18}
          />
        );
      default:
        return null;
    }
  };
  const groupParentFilter = (key: string, meta: PrimaryRowMeta): CellFilter => {
    switch (groupBy) {
      case "brand":
        return { kind: "brand", brandSlug: key };
      case "account":
        return { kind: "account", accountId: key, postType: null };
      case "postType":
        return { kind: "postType", postType: key };
      case "platform":
      default:
        return { kind: "platform", platform: meta.platform };
    }
  };

  const renderGroupParent = (
    group: { key: string; label: string; meta: PrimaryRowMeta; rows: string[] },
    expanded: boolean,
  ) => {
    const { key, label, meta, rows: childRows } = group;
    const rangeTotal = sumRangeForRows(childRows, activeTab);
    const filter = groupParentFilter(key, meta);
    const icon = groupParentIcon(meta);
    return (
      <tr
        key={`group-${key}`}
        onClick={() => toggleGroup(key)}
        className={cn(
          "border-b border-border hover:bg-accent/40 transition-colors cursor-pointer select-none",
          expanded && "bg-accent/20",
        )}
      >
        <td className="sticky left-0 bg-inherit px-3 sm:px-4 py-2 text-xs sm:text-sm font-semibold text-foreground z-10">
          <div className="flex items-center gap-2">
            <ChevronRightIcon
              className={cn(
                "size-3.5 text-muted-foreground transition-transform",
                expanded && "rotate-90",
              )}
            />
            {icon}
            <span>{label}</span>
            <span className="text-[10px] font-normal text-muted-foreground tabular-nums">
              {childRows.length}
            </span>
          </div>
        </td>
        {periods.map((p) => {
          const v = sumPeriodForRows(childRows, p.label, activeTab);
          return (
            <td
              key={p.label}
              onClick={(e) => e.stopPropagation()}
              className={`px-2 py-2 text-center tabular-nums font-medium ${
                v === 0 ? "text-border" : "text-foreground"
              }`}
            >
              {cellContent(formatValue(v), v, filter, p.start, p.end)}
            </td>
          );
        })}
        <td
          onClick={(e) => e.stopPropagation()}
          className="px-3 py-2 text-center font-semibold text-foreground bg-accent/40 tabular-nums"
        >
          {cellContent(
            formatValue(rangeTotal),
            rangeTotal,
            filter,
            rangeStart,
            rangeEnd,
          )}
        </td>
      </tr>
    );
  };

  // Stacking a ratio (views per post) would add averages together.
  const effectiveView: TableView =
    view === "stacked" && activeTab === "viewsPerPost" ? "lines" : view;

  const noun = rowMeta ? GROUP_NOUN[groupBy] : filterKey;

  // The comparison range's rows, bucketed the way this table's series are
  // keyed: by group when grouping, else by row label.
  const compareRows = useMemo(() => {
    if (!compare) return null;
    const byKey = new Map<string, string[]>();
    const all = Object.keys(compare.metrics["production"] ?? {});
    for (const row of all) {
      const meta = rowMeta ? compare.rowMeta?.[row] : undefined;
      const key = (meta && groupKeyOf(meta, groupBy)) || row;
      byKey.set(key, [...(byKey.get(key) ?? []), row]);
    }
    return { byKey, all };
  }, [compare, rowMeta, groupBy]);
  // Daily view: days that aren't over yet stay out of the change, on both
  // sides (openDayIndices). Not for views per post: an average can't have a
  // day subtracted from it, and a short day doesn't drag it down anyway.
  const todayKey = format(new Date(), "yyyy-MM-dd");
  const openDays = useMemo(
    () => (activeTab === "viewsPerPost" ? [] : openDayIndices(periods, todayKey)),
    [activeTab, periods, todayKey],
  );
  const compareFor = (keys: string[] | null, values: number[], total: number) => {
    if (!compare || !compareRows) return undefined;
    const childRows = keys ? keys.flatMap((k) => compareRows.byKey.get(k) ?? []) : compareRows.all;
    const before = compare.periods.map((p) => sumPeriod(compare.metrics, childRows, p.label, activeTab));
    const beforeTotal = sumRange(compare.metrics, childRows, activeTab);
    const drop = (xs: number[]) => openDays.reduce((sum, i) => sum + (xs[i] ?? 0), 0);
    return {
      values: before,
      total: beforeTotal,
      basis: openDays.length
        ? { now: total - drop(values), before: beforeTotal - drop(before) }
        : undefined,
    };
  };
  const compareTotal = compareFor(
    null,
    periods.map((p) => periodTotals[p.label] ?? 0),
    grandTotal,
  );
  const completeDays = periods.length - openDays.length;
  const chartCompare: ChartCompare | null =
    compare && compare.periods.length > 0
      ? {
          periods: compare.periods,
          name: compare.name,
          basisNote: openDays.length
            ? `in the matching ${completeDays === 1 ? "day" : `${completeDays} days`}, leaving today out because it isn't over`
            : undefined,
          range: formatDateRange(
            compare.periods[0].start,
            compare.periods[compare.periods.length - 1].end,
          ),
        }
      : null;

  // Chart series = the table's parent rows (or flat rows), with the same
  // per-period sums the table shows. Built only when a chart is on screen.
  const chart = (() => {
    if (effectiveView === "table") return null;
    type Base = Omit<ChartSeries, "color"> & { rows: string[]; keys: string[] };
    const withValues = (
      key: string,
      label: string,
      childRows: string[],
      icon?: ReactNode,
      keys: string[] = [key],
    ): Base => {
      const values = periods.map((p) => sumPeriodForRows(childRows, p.label, activeTab));
      const total = sumRangeForRows(childRows, activeTab);
      return { key, label, icon, rows: childRows, keys, values, total, compare: compareFor(keys, values, total) };
    };
    const base: Base[] = (
      groups
        ? [
            ...groups.groups.map((g) => withValues(g.key, g.label, g.rows, groupParentIcon(g.meta))),
            ...groups.misc.map((r) => withValues(r, r, [r])),
          ]
        : rows.map((r) => withValues(r, r, [r]))
      // A series that went quiet still shows while the comparison range
      // had something: "down 100%" is worth seeing.
    ).filter((s) => s.total > 0 || s.values.some((v) => v > 0) || (s.compare?.total ?? 0) > 0);

    const series: ChartSeries[] =
      effectiveView === "multiples"
        ? base.map((s) => ({ ...s, color: "var(--viz-1)" }))
        : capSeries(base, (rest) =>
            withValues(
              "__other",
              `Other (${rest.length})`,
              rest.flatMap((s) => s.rows),
              undefined,
              rest.flatMap((s) => s.keys),
            ),
          ).map((s, i) => ({
            ...s,
            color: s.key === "__other" ? "var(--viz-other)" : `var(--viz-${i + 1})`,
          }));
    return {
      series,
      partialIndex: inProgressIndex(periods, format(new Date(), "yyyy-MM-dd")),
      periodTotals:
        activeTab === "viewsPerPost" ? undefined : periods.map((p) => periodTotals[p.label]),
      // Everything combined — the table's Total row, as a series.
      totalSeries: {
        key: "__total",
        label: `All ${noun}s`,
        values: periods.map((p) => periodTotals[p.label] ?? 0),
        total: grandTotal,
        color: "var(--foreground)",
        compare: compareTotal,
      },
    };
  })();

  // The table cell a chart series stands for, as a Content-list filter: a
  // group parent's, else the row's own. "Other" spans several rows → none.
  const seriesFilter = (key: string): CellFilter => {
    const group = groups?.groups.find((g) => g.key === key);
    if (group) return groupParentFilter(group.key, group.meta);
    if (!rows.includes(key)) return null;
    const meta = rowMeta?.[key];
    if (meta) return { kind: "account", accountId: meta.accountId, postType: meta.postType };
    // A grouped table's "Misc" rows link to the period as a whole, as their cells do.
    if (groups) return null;
    return filterKey === "format" ? { kind: "format", format: key } : { kind: "platform", platform: key };
  };

  const viewOptions: { key: TableView; label: string; icon: ReactNode; disabled?: boolean }[] = [
    { key: "table", label: "Table", icon: <Table2 className="size-3.5" /> },
    { key: "lines", label: "Lines", icon: <ChartLine className="size-3.5" /> },
    { key: "multiples", label: `Per ${noun}`, icon: <LayoutGrid className="size-3.5" /> },
    {
      key: "stacked",
      label: "Stacked",
      icon: <ChartColumnStacked className="size-3.5" />,
      disabled: activeTab === "viewsPerPost",
    },
  ];

  return (
    <div className="rounded-lg border border-border bg-card overflow-hidden">
      <div className="px-4 sm:px-5 py-3 sm:py-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          <p className="text-xs text-muted-foreground mt-0.5">{description}</p>
        </div>
        <div
          role="radiogroup"
          aria-label="View"
          className="inline-flex items-center rounded-lg border border-border bg-accent/40 p-0.5"
        >
          {viewOptions.map((o) => {
            const active = effectiveView === o.key;
            return (
              <button
                key={o.key}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={o.disabled}
                title={o.disabled ? "Views per post is an average, so it can't stack" : o.label}
                onClick={() => {
                  if (o.key !== effectiveView) trackUsage(`dashboard:chart-view:${o.key}`);
                  setView(o.key);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all",
                  active
                    ? "bg-background text-foreground shadow-sm ring-1 ring-border"
                    : "text-muted-foreground hover:text-foreground",
                  o.disabled && "opacity-40 cursor-not-allowed hover:text-muted-foreground",
                )}
              >
                {o.icon}
                <span className="hidden sm:inline">{o.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="px-3 sm:px-5 py-2 border-b border-border flex gap-1 bg-accent/30 overflow-x-auto">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              activeTab === tab.key
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground hover:bg-accent"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {compareStatus && periods.length > 0 && (
        <CompareSummary
          total={grandTotal}
          unit={METRIC_UNIT[activeTab]}
          range={formatDateRange(rangeStart, rangeEnd)}
          compare={chartCompare}
          compareTotal={compareTotal}
          status={compareStatus}
          note={
            activeTab === "views" || activeTab === "viewsPerPost"
              ? "Views count each post's total to date, so the newest posts are still climbing."
              : undefined
          }
          formatValue={formatValue}
        />
      )}

      {chart ? (
        <PeriodChart
          view={effectiveView as ChartView}
          series={chart.series}
          periods={periods}
          partialIndex={chart.partialIndex}
          periodTotals={chart.periodTotals}
          totalSeries={chart.totalSeries}
          compare={chartCompare}
          formatValue={formatValue}
          topPost={topPosts ? (i) => topPosts[periods[i]?.label ?? ""] ?? null : undefined}
          seriesHref={
            linkable
              ? (key, i) => {
                  const p = periods[i];
                  const s = chart.series.find((x) => x.key === key);
                  const filter = s && (s.values[i] ?? 0) > 0 ? seriesFilter(key) : null;
                  return p && filter ? buildContentUrl(brand!, filter, p.start, p.end) : null;
                }
              : undefined
          }
          periodHref={
            linkable
              ? (i) => {
                  const p = periods[i];
                  const any =
                    chart.series.some((s) => (s.values[i] ?? 0) > 0) ||
                    (chart.totalSeries?.values[i] ?? 0) > 0;
                  // The table's Total cell for this period: every post in it.
                  return p && any ? buildContentUrl(brand!, null, p.start, p.end) : null;
                }
              : undefined
          }
        />
      ) : (
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border bg-accent/50">
              <th className="sticky left-0 bg-accent/50 px-3 sm:px-4 py-2.5 text-left font-medium text-muted-foreground min-w-[120px] sm:min-w-[220px] z-10 font-mono uppercase tracking-wider text-[10px]">
                Metric
              </th>
              {periods.map((p) => (
                <th
                  key={p.label}
                  title={formatPeriodRange(p)}
                  className="px-2 py-2.5 text-center font-medium text-muted-foreground min-w-[52px] font-mono uppercase tracking-wider text-[10px] cursor-help"
                >
                  {p.label}
                </th>
              ))}
              <th className="px-3 py-2.5 text-center font-medium text-foreground min-w-[64px] bg-accent font-mono uppercase tracking-wider text-[10px]">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {groups ? (
              <>
                {groups.groups.map((g) => {
                  const expanded = expandedGroups.has(g.key);
                  return (
                    <Fragment key={`group-frag-${g.key}`}>
                      {renderGroupParent(g, expanded)}
                      {expanded && g.rows.map((row) => renderChildRow(row))}
                    </Fragment>
                  );
                })}
                {groups.misc.map((row) => renderChildRow(row))}
              </>
            ) : (
              rows.map((row) => {
                const flatFilter: CellFilter =
                  filterKey === "format"
                    ? { kind: "format", format: row }
                    : { kind: "platform", platform: row };
                return (
                  <tr
                    key={row}
                    className="border-b border-border/50 hover:bg-accent/30 transition-colors"
                  >
                    <td className="sticky left-0 bg-card px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium text-foreground z-10">
                      {row}
                    </td>
                    {periods.map((p) => {
                      const value = data[row]?.[p.label] || 0;
                      const display = formatValue(value);
                      return (
                        <td
                          key={p.label}
                          className={`px-2 py-2 text-center tabular-nums ${
                            value === 0 ? "text-border" : "text-foreground"
                          }`}
                        >
                          {cellContent(display, value, flatFilter, p.start, p.end)}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-center font-semibold text-foreground bg-accent/30 tabular-nums">
                      {cellContent(
                        formatValue(rowTotals[row]),
                        rowTotals[row],
                        flatFilter,
                        rangeStart,
                        rangeEnd,
                      )}
                    </td>
                  </tr>
                );
              })
            )}
            <tr className="border-t-2 border-border bg-accent/50 font-semibold">
              <td className="sticky left-0 bg-accent/50 px-3 sm:px-4 py-2 text-xs sm:text-sm text-foreground z-10 font-mono uppercase tracking-wider text-[10px]">
                Total
              </td>
              {periods.map((p) => {
                const v = periodTotals[p.label];
                return (
                  <td
                    key={p.label}
                    className="px-2 py-2 text-center text-foreground tabular-nums"
                  >
                    {cellContent(formatValue(v), v, null, p.start, p.end)}
                  </td>
                );
              })}
              <td className="px-3 py-2 text-center text-foreground bg-accent tabular-nums">
                {cellContent(
                  formatValue(grandTotal),
                  grandTotal,
                  null,
                  rangeStart,
                  rangeEnd,
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}
