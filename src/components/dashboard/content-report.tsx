"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useToday } from "@/lib/hooks/use-today";
import { format, subDays } from "date-fns";
import {
  ComparePill,
  FilterPills,
  activePresetValue,
  resolvePreset,
  type FilterAccount,
} from "./filter-pills";
import { MetricTiles } from "./metric-tiles";
import { BrandPaceStrip } from "./brand-pace-strip";
import { DashboardHeader } from "./dashboard-header";
import { WinnersStrip } from "./winners-strip";
import { PeriodTable, type GroupDim } from "./period-table";
import type { ContentReportData } from "@/types";
import { rehydrateReportAccounts, type HydratedContentReportData } from "@/lib/report-hydrate";
import { useUrlState } from "@/lib/hooks/use-url-state";
import { downloadChannelSummaryCsv } from "@/lib/export-csv";
import { useRememberListUrl } from "@/lib/hooks/use-remember-list-url";
import { useSearchParams } from "next/navigation";
import { trackUsage } from "@/lib/usage/track";
import { dashboardFilterMarks } from "@/lib/usage/dashboard-filter-marks";
import { compareName, compareRange, formatDateRange, parseCompare } from "@/lib/report-compare";
import {
  VIEW_HABITS_STORAGE_KEY,
  habitsToRestore,
  parseHabits,
  recordPick,
} from "@/lib/dashboard/view-habit";

const PLATFORM_TABS = [
  { key: "production" as const, label: "Production" },
  { key: "views" as const, label: "Views" },
  { key: "clicks" as const, label: "Clicks" },
  { key: "leads" as const, label: "Leads" },
  { key: "viewsPerPost" as const, label: "Views Per Post" },
];

// Table heading suffix per group-by dimension ("… by Brand" / "… by Platform").
const GROUP_BY_TITLE: Record<string, string> = {
  brand: "Brand",
  platform: "Platform",
  account: "Account",
  postType: "Post Type",
};

/** The dashboard's own defaults — a habit equal to these restores nothing. */
const VIEW_DEFAULTS = { range: "90d", viewType: "weekly" } as const;

/**
 * Fold the person's own range / interval picks into this browser's habits.
 * Only the first pick of each filter per visit counts (`counted`, one Set
 * per mount) — later picks in the same visit are exploring (view-habit.ts).
 */
function rememberPicks(
  prev: Record<string, string>,
  next: Record<string, string>,
  counted: Set<string>,
) {
  try {
    const now = new Date();
    const day = format(now, "yyyy-MM-dd");
    let habits = parseHabits(window.localStorage.getItem(VIEW_HABITS_STORAGE_KEY));
    let changed = false;
    if ((prev.startDate !== next.startDate || prev.endDate !== next.endDate) && !counted.has("range")) {
      counted.add("range");
      habits = recordPick(habits, "range", activePresetValue(next.startDate, next.endDate, now), day);
      changed = true;
    }
    if (prev.viewType !== next.viewType && !counted.has("viewType")) {
      counted.add("viewType");
      habits = recordPick(habits, "viewType", next.viewType, day);
      changed = true;
    }
    if (changed) window.localStorage.setItem(VIEW_HABITS_STORAGE_KEY, JSON.stringify(habits));
  } catch {
    // Private mode / quota — the dashboard just opens on its defaults.
  }
}

export function ContentReport({ brand }: { brand: string }) {
  // useToday, not `new Date()`: server (UTC) and browser (local) must agree
  // on the hydration pass — see use-today.ts.
  const today = useToday();
  const { defaultStart, defaultEnd } = useMemo(
    () => ({
      defaultStart: format(subDays(today.date, 90), "yyyy-MM-dd"),
      defaultEnd: today.inclusiveOfUtc,
    }),
    [today],
  );

  // On the cross-brand /all view, grouping the primary table by brand is the
  // most useful default; on a single-brand dashboard "by brand" is a no-op so
  // we default to the platform breakdown instead.
  const isAll = brand === "all";
  const filters = useUrlState({
    platform: { default: "all" },
    accountId: { default: "all" },
    postType: { default: "all" },
    channels: { default: "all" },
    format: { default: "all" },
    source: { default: "all" },
    origin: { default: "all" },
    provenOnly: { default: "0" },
    startDate: { default: defaultStart },
    endDate: { default: defaultEnd },
    viewType: { default: "weekly" },
    groupBy: { default: isAll ? "brand" : "platform" },
    // "previous" | "year" | "off" | a yyyy-MM-dd custom start (report-compare.ts).
    compare: { default: "previous" },
  });
  const {
    platform: selectedPlatformKey,
    accountId: selectedAccountId,
    postType: selectedPostType,
    channels: selectedChannels,
    format: selectedFormat,
    source: selectedSource,
    origin: selectedOrigin,
    provenOnly: provenOnlyFlag,
    startDate,
    endDate,
    viewType,
    groupBy: groupByRaw,
    compare: compareRaw,
  } = filters.values;
  const provenOnly = provenOnlyFlag === "1";
  // "Brand" grouping only makes sense across brands; on a single-brand page,
  // fall back to platform even if the URL carries groupBy=brand (e.g. from a
  // link or a switched brand tab).
  const groupBy: GroupDim =
    !isAll && groupByRaw === "brand" ? "platform" : (groupByRaw as GroupDim);

  useRememberListUrl({ brand, listKey: "dashboard" });

  // Which filter people change, and to what (dashboard-filter-marks.ts).
  // Keyed on the URL, not on `filters.values`: the date defaults move on
  // hydration (useToday) without anyone touching a filter.
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const lastFilters = useRef<{ search: string; values: Record<string, string> } | null>(null);
  // Set while we apply a remembered view, so that URL change isn't counted
  // as the person picking it (no filter mark, no habit update).
  const restoringSearch = useRef<string | null>(null);
  // Filters whose first pick this visit is already counted as a habit.
  const countedThisVisit = useRef(new Set<string>());
  useEffect(() => {
    const values = filters.values as Record<string, string>;
    const prev = lastFilters.current;
    lastFilters.current = { search, values };
    if (!prev || prev.search === search) return;
    if (restoringSearch.current !== null) {
      restoringSearch.current = null;
      return;
    }
    for (const mark of dashboardFilterMarks(prev.values, values)) trackUsage(mark, brand);
    rememberPicks(prev.values, values, countedThisVisit.current);
  }, [search, filters.values, brand]);

  // Open on the range / interval this browser keeps picking (view-habit.ts).
  // Only on an arrival with no range or interval in the URL — a link, a
  // back-navigation or a shared URL always wins.
  const restoredOnce = useRef(false);
  useEffect(() => {
    if (restoredOnce.current) return;
    restoredOnce.current = true;
    if (["startDate", "endDate", "viewType"].some((k) => searchParams.has(k))) return;
    let habits;
    try {
      habits = habitsToRestore(
        parseHabits(window.localStorage.getItem(VIEW_HABITS_STORAGE_KEY)),
        format(new Date(), "yyyy-MM-dd"),
        VIEW_DEFAULTS,
      );
    } catch {
      return;
    }
    const patch: { startDate?: string; endDate?: string; viewType?: string } = {};
    const r = habits.range ? resolvePreset(habits.range, new Date()) : null;
    if (r) {
      patch.startDate = format(r.startDate, "yyyy-MM-dd");
      patch.endDate = format(r.endDate, "yyyy-MM-dd");
    }
    if (habits.viewType) patch.viewType = habits.viewType;
    if (Object.keys(patch).length === 0) return;
    restoringSearch.current = "pending";
    filters.setMany(patch);
    trackUsage("dashboard:view-remembered", brand);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);

  const [data, setData] = useState<HydratedContentReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [showExportConfirm, setShowExportConfirm] = useState(false);

  // Accounts for the new Account dropdown. Fetched once per mount; the
  // picker's cascade logic inside FilterPills filters them by platform.
  const [accounts, setAccounts] = useState<FilterAccount[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/accounts");
        if (!res.ok) return;
        const json = (await res.json()) as {
          accounts: Array<{
            id: string;
            platform: string;
            handle: string;
            avatarUrl: string | null;
            brandSlug: string;
            brandLabel: string;
          }>;
        };
        // Scope the account dropdown to the brand this dashboard is rendering.
        // `brand === "all"` is the cross-brand /all view — show every account
        // so the picker isn't empty.
        if (!cancelled) {
          setAccounts(
            brand === "all"
              ? json.accounts
              : json.accounts.filter((a) => a.brandSlug === brand)
          );
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [brand]);

  // Filter changes fire overlapping requests; only the newest one may land,
  // so a slow wide-range response can't overwrite a newer, narrower one.
  // Everything a report request carries except its date range — shared by
  // the report on screen and its "Compare to" twin, so they can't drift.
  const scopeParams = useMemo(
    () => ({
      brand,
      viewType,
      platformKey: selectedPlatformKey,
      accountId: selectedAccountId,
      postType: selectedPostType,
      channels: selectedChannels,
      format: selectedFormat,
      source: selectedSource,
      origin: selectedOrigin,
      provenOnly: provenOnly ? "1" : "0",
      // Aggregates only — the dashboard never renders the item list.
      items: "0",
    }),
    [brand, viewType, selectedPlatformKey, selectedAccountId, selectedPostType, selectedChannels, selectedFormat, selectedSource, selectedOrigin, provenOnly],
  );

  const requestSeq = useRef(0);
  const fetchReport = useCallback(async () => {
    const seq = ++requestSeq.current;
    const isStale = () => seq !== requestSeq.current;
    setLoading(true);
    setFetchError(null);
    try {
      const params = new URLSearchParams({ ...scopeParams, startDate, endDate });
      const res = await fetch(`/api/reports/content?${params}`);
      const text = await res.text();
      if (isStale()) return;
      const contentType = res.headers.get("content-type") || "";
      const looksJson = contentType.includes("application/json") || text.trim().startsWith("{");

      if (!looksJson) {
        // Typical cause: Heroku / router HTML error page (timeout, 503, auth redirect).
        setData(null);
        setFetchError(
          `Report API returned HTTP ${res.status} (non-JSON response). The server likely timed out or crashed — try Retry in a moment.`
        );
        return;
      }

      let json: { error?: string; byPlatform?: unknown } | null = null;
      try {
        json = JSON.parse(text);
      } catch {
        setData(null);
        setFetchError(`Report API returned HTTP ${res.status} with malformed JSON.`);
        return;
      }

      if (!res.ok || !json?.byPlatform) {
        setData(null);
        setFetchError(json?.error || `Report API returned HTTP ${res.status}`);
        return;
      }
      setData(rehydrateReportAccounts(json as ContentReportData));
    } catch (err) {
      if (isStale()) return;
      console.error("Failed to fetch report:", err);
      setFetchError(err instanceof Error ? err.message : "Failed to fetch report");
      setData(null);
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [scopeParams, startDate, endDate]);

  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  // Compare to: the same report over an earlier range, fetched once the
  // report on screen has landed (its range comes from that report's own
  // periods — report-compare.ts). Kept with the report + range it belongs
  // to, so a stale comparison never sits under fresh numbers.
  const compareSpec = useMemo(() => parseCompare(compareRaw), [compareRaw]);
  const compareWindowFor = useCallback(
    (spec: ReturnType<typeof parseCompare>) =>
      data ? compareRange(data.periods, startDate, viewType, spec, data.weekStartDay) : null,
    [data, startDate, viewType],
  );
  const compareWindow = useMemo(() => compareWindowFor(compareSpec), [compareWindowFor, compareSpec]);
  const compareStart = compareWindow?.startDate ?? null;
  const compareEnd = compareWindow?.endDate ?? null;
  const [compareResult, setCompareResult] = useState<{
    report: HydratedContentReportData;
    range: string;
    data: ContentReportData | null;
  } | null>(null);
  useEffect(() => {
    if (!data || loading || !compareStart || !compareEnd) return;
    const range = `${compareStart}|${compareEnd}`;
    let cancelled = false;
    (async () => {
      let json: ContentReportData | null = null;
      try {
        const params = new URLSearchParams({
          ...scopeParams,
          startDate: compareStart,
          endDate: compareEnd,
          tiles: "0",
        });
        const res = await fetch(`/api/reports/content?${params}`);
        const body = res.ok ? await res.json() : null;
        if (body?.byPlatform && Array.isArray(body.periods)) json = body as ContentReportData;
      } catch {
        // Falls through as a failed comparison; the report itself is fine.
      }
      if (!cancelled) setCompareResult({ report: data, range, data: json });
    })();
    return () => {
      cancelled = true;
    };
  }, [data, loading, compareStart, compareEnd, scopeParams]);

  const compareSettled =
    compareResult &&
    compareResult.report === data &&
    compareResult.range === `${compareStart}|${compareEnd}`
      ? compareResult
      : null;
  const compareStatus: "ready" | "loading" | "failed" | "off" =
    compareSpec.mode === "off" || !compareWindow
      ? "off"
      : !compareSettled
        ? "loading"
        : compareSettled.data
          ? "ready"
          : "failed";
  const compare =
    data && compareSettled?.data
      ? {
          periods: compareSettled.data.periods,
          metrics: compareSettled.data.byPlatform,
          rowMeta: compareSettled.data.primaryRowMeta,
          name: compareName(compareSpec, viewType, data.periods.length),
        }
      : null;

  const hintFor = (mode: "previous" | "year") => {
    const w = compareWindowFor({ mode });
    return w ? formatDateRange(w.startDate, w.endDate) : undefined;
  };
  const comparePill = (
    <ComparePill
      value={compareRaw}
      onChange={(v) => filters.set("compare", v)}
      customHint={
        compareSpec.mode === "custom" && compareWindow
          ? formatDateRange(compareWindow.startDate, compareWindow.endDate)
          : undefined
      }
      options={[
        { value: "previous", label: "Previous period", hint: hintFor("previous") },
        { value: "year", label: "Same period last year", hint: hintFor("year") },
        { value: "off", label: "No comparison" },
      ]}
    />
  );

  const currentPeriodLabel = data?.periods?.length
    ? data.periods[data.periods.length - 1]?.label
    : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <DashboardHeader brand={brand} />

      {/* Error banner */}
      {fetchError && !loading && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          <div className="font-medium">Failed to load dashboard data</div>
          <div className="mt-0.5 text-xs break-words">{fetchError}</div>
          <button
            onClick={() => fetchReport()}
            className="mt-2 text-xs underline hover:no-underline"
          >
            Retry
          </button>
        </div>
      )}

      {/* Goal tiles — show first */}
      {data ? (
        <MetricTiles
          productionData={data.byPlatform.production}
          viewsData={data.byPlatform.views}
          formatData={data.byFormat.production}
          weekProgress={data.weekProgress}
          weekStartDay={data.weekStartDay}
          currentPeriodLabel={currentPeriodLabel}
          weeklyGoal={data.weeklyGoal}
          weeklyViewsGoal={data.weeklyViewsGoal}
          brand={brand}
          weekOverWeek={data.weekOverWeek}
          provenSummary={data.provenSummary}
          thisWeek={data.thisWeek}
        />
      ) : !fetchError ? (
        <div className="flex items-center justify-center py-12">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Spinner />
            <span className="text-sm">Loading report...</span>
          </div>
        </div>
      ) : null}

      <WinnersStrip brand={brand} />
      <BrandPaceStrip brand={brand} />

      <FilterPills
        startDate={startDate}
        endDate={endDate}
        viewType={viewType}
        selectedGroupBy={groupBy}
        showBrandGroup={isAll}
        onGroupByChange={(v) => filters.set("groupBy", v)}
        selectedPlatformKey={selectedPlatformKey}
        selectedAccountId={selectedAccountId}
        selectedPostType={selectedPostType}
        selectedChannels={selectedChannels}
        selectedFormat={selectedFormat}
        selectedSource={selectedSource}
        selectedOrigin={selectedOrigin}
        provenOnly={provenOnly}
        accounts={accounts}
        formats={data?.formats ?? []}
        offerNoFormat
        onStartDateChange={(v) => filters.set("startDate", v)}
        onEndDateChange={(v) => filters.set("endDate", v)}
        onDateRangeChange={(s, e) => filters.setMany({ startDate: s, endDate: e })}
        onViewTypeChange={(v) => filters.set("viewType", v)}
        onScopeChange={(patch) => filters.setMany(patch)}
        onFormatChange={(v) => filters.set("format", v)}
        onSourceChange={(v) => filters.set("source", v)}
        onOriginChange={(v) => filters.set("origin", v)}
        onProvenOnlyChange={(v) => filters.set("provenOnly", v ? "1" : "0")}
        compareSlot={comparePill}
      />

      {/* Primary breakdown table — grouped by the selected dimension */}
      {data ? (
        <div
          className={`space-y-6 transition-opacity ${loading ? "opacity-50 pointer-events-none" : ""}`}
          aria-busy={loading}
        >
          <div className="flex flex-wrap items-center justify-end gap-3">
            {!loading && data.clampedStartDate && (
              <p className="mr-auto text-xs text-muted-foreground">
                Showing from {format(new Date(data.clampedStartDate + "T00:00:00"), "MMM d, yyyy")} —{" "}
                {viewType === "daily" ? "Daily is capped at 1 year" : "Weekly is capped at 2 years"}.
                Switch to Monthly for the full range.
              </p>
            )}
            {loading && (
              <div className="mr-auto flex items-center gap-2 text-sm text-muted-foreground" role="status">
                <Spinner />
                Updating report…
              </div>
            )}
            <div className="relative">
              <button
                onClick={() => setShowExportConfirm((v) => !v)}
                className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-accent transition-colors"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                Export CSV
              </button>
              {showExportConfirm && (
                <div className="absolute right-0 top-full mt-2 w-80 rounded-lg border border-border bg-background shadow-lg p-4 z-10">
                  <p className="text-sm font-medium mb-1">Export channel metrics</p>
                  <p className="text-xs text-muted-foreground mb-4">
                    Views for LinkedIn, Threads, Instagram posts, and YouTube Community are estimated from likes using a platform-specific multiplier. These are flagged in the{" "}
                    <span className="font-medium text-foreground">Est. Views</span>{" "}
                    column of the export.
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={() => setShowExportConfirm(false)}
                      className="text-sm text-muted-foreground hover:text-foreground transition-colors px-3 py-1.5"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => {
                        downloadChannelSummaryCsv(data.channelSummary ?? [], brand, startDate, endDate);
                        setShowExportConfirm(false);
                      }}
                      className="text-sm font-medium rounded-md bg-foreground text-background px-3 py-1.5 hover:opacity-90 transition-opacity"
                    >
                      Download CSV
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
          <PeriodTable
            title={
              data.showingFormats
                ? "Content Production (by Format)"
                : `Content Production (by ${GROUP_BY_TITLE[groupBy] ?? "Platform"})`
            }
            description="Track content created across all platforms."
            periods={data.periods}
            metrics={data.byPlatform}
            tabs={PLATFORM_TABS}
            brand={brand}
            filterKey={data.showingFormats ? "format" : "platform"}
            rowMeta={data.showingFormats ? undefined : data.primaryRowMeta}
            groupBy={data.showingFormats ? undefined : groupBy}
            compare={compare}
            compareStatus={compareStatus}
            topPosts={data.topPostByPeriod}
          />
        </div>
      ) : !loading && !fetchError ? (
        <div className="text-center py-20">
          <p className="text-muted-foreground text-sm">
            No data available. Try syncing from Notion.
          </p>
        </div>
      ) : null}
    </div>
  );
}

function Spinner() {
  return (
    <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );
}
