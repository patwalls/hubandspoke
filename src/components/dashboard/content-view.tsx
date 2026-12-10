"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useToday } from "@/lib/hooks/use-today";
import { format, subDays } from "date-fns";
import { FilterPills, SelectPill } from "./filter-pills";
import { PerformanceTable } from "./performance-table";
import type { ContentReportData } from "@/types";
import { rehydrateReportAccounts, type HydratedContentReportData } from "@/lib/report-hydrate";
import type { PickerAccount } from "@/components/ui/account-post-type-picker";
import { useUrlState } from "@/lib/hooks/use-url-state";
import { useRememberListUrl } from "@/lib/hooks/use-remember-list-url";
import { ReportCache, loadMode } from "@/lib/content-list/report-cache";
import { saveReturnSpot, takeReturnSpot } from "@/lib/content-list/return-spot";
import { trackUsage } from "@/lib/usage/track";
import { DEFAULT_SORT, parseListSort } from "@/lib/content-list/sort-state";
import dynamic from "next/dynamic";
// Lazy: these alternate views load only when selected via the "Other" pill —
// keeping them out of the default content-list chunk.
const BangersView = dynamic(() => import("./bangers-view").then((m) => m.BangersView), { ssr: false });
const DuplicatesView = dynamic(() => import("./duplicates-view").then((m) => m.DuplicatesView), { ssr: false });

interface ContentViewProps {
  brand: string;
}

// MATG has a legacy bespoke endpoint that hard-codes its brand slug and
// does its own weekly-goal math. Every other brand goes through the
// generic report endpoint, which takes `brand` as a query param. The old
// fallback to `/api/reports/content` without a brand param meant any new
// brand (e.g. my-first-million) silently showed Starter Story content.
const LEGACY_REPORT_API: Record<string, string> = {
  matg: "/api/reports/matg",
};

// Survives client-side navigation: back from a post shows the list at once.
const reportCache = new ReportCache<HydratedContentReportData>();

export function ContentView({ brand }: ContentViewProps) {
  // Default date range is a rolling 90 days back from "today". Memoize so
  // the hook's default-pruning sees a stable string per render (the wall
  // clock only ticks across midnight; pruning a value that matches today's
  // default but won't match tomorrow's is a fair trade-off — see
  // use-url-state.ts notes).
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

  // Dashboard drill-through links build URLs with `?platform=<row-label>`,
  // which has always been the canonical URL key. The hook reads it
  // directly. (A legacy alias `?platformKey=` was accepted by the
  // pre-2026-05-22 hand-rolled seeding; not worth carrying forward — the
  // alias only fired on first mount and Dashboard always used `platform`.)
  const filters = useUrlState({
    view: { default: "list" },
    platform: { default: "all" },
    accountId: { default: "all" },
    postType: { default: "all" },
    channels: { default: "all" },
    format: { default: "all" },
    source: { default: "all" },
    origin: { default: "all" },
    startDate: { default: defaultStart },
    endDate: { default: defaultEnd },
    viewType: { default: "weekly" },
    // The table's sort + search: in the URL so a trip to a post and back
    // (or a shared link) keeps them — src/lib/content-list/sort-state.ts.
    sort: { default: DEFAULT_SORT.key },
    dir: { default: DEFAULT_SORT.dir },
    q: { default: "", debounceMs: 300 },
  });
  const {
    view: activeView,
    platform: selectedPlatformKey,
    accountId: selectedAccountId,
    postType: selectedPostType,
    channels: selectedChannels,
    format: selectedFormat,
    source: selectedSource,
    origin: selectedOrigin,
    startDate,
    endDate,
    viewType,
  } = filters.values;
  const listSort = parseListSort(filters.values.sort, filters.values.dir);

  // Persist the URL so the detail page's `<BackLink listKey="content">`
  // can land the user back here with filters intact.
  useRememberListUrl({ brand, listKey: "content" });

  const [data, setData] = useState<HydratedContentReportData | null>(null);
  const [loading, setLoading] = useState(true);
  // A filter changed while rows are on screen: keep them, dimmed, until the
  // new report lands (no spinner flash).
  const [refreshing, setRefreshing] = useState(false);
  // Fetched once per mount — the create-item dialog's account picker reads
  // this. Kept narrow (no filtering yet); add-form picker filters by
  // `brandSlug` prop so all-brand fetch is fine.
  const [accounts, setAccounts] = useState<PickerAccount[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/accounts");
        if (!res.ok) return;
        const json = (await res.json()) as {
          accounts: Array<{
            id: string;
            brandSlug: string;
            brandLabel: string;
            platform: string;
            handle: string;
            displayName: string | null;
            avatarUrl: string | null;
            isActive: boolean;
            syncedFromNotion: boolean;
          }>;
        };
        // Scope the Account filter dropdown to the brand we're viewing —
        // otherwise MATG's dashboard lists Starter Story accounts and vice
        // versa. `brand === "all"` is the cross-brand /all view; show every
        // account in that case so the picker isn't empty.
        if (!cancelled) {
          setAccounts(
            brand === "all"
              ? json.accounts
              : json.accounts.filter((a) => a.brandSlug === brand)
          );
        }
      } catch {
        /* non-fatal — picker just shows empty state */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [brand]);

  // The cross-brand /all view never uses the MATG-specific endpoint, even
  // though "matg" is a real brand slug — `brand === "all"` falls through to
  // the generic report endpoint and the queries.ts side handles the
  // no-filter aggregation.
  const apiBase = brand === "all"
    ? "/api/reports/content"
    : LEGACY_REPORT_API[brand] ?? "/api/reports/content";

  // Bumped per request so a slow, older report can't overwrite a newer one
  // when someone flips filters quickly.
  const requestSeq = useRef(0);
  // Read, not watched: whether rows are on screen decides how to wait, not
  // when to fetch.
  const hasRowsRef = useRef(false);
  useEffect(() => {
    hasRowsRef.current = data !== null;
  }, [data]);

  const fetchReport = useCallback(async () => {
    const seq = ++requestSeq.current;
    const params = new URLSearchParams({
      brand,
      startDate,
      endDate,
      viewType,
      platformKey: selectedPlatformKey,
      accountId: selectedAccountId,
      postType: selectedPostType,
      channels: selectedChannels,
      format: selectedFormat,
      source: selectedSource,
      origin: selectedOrigin,
    });
    const url = `${apiBase}?${params}`;
    const cached = reportCache.get(url);
    const mode = loadMode(cached !== undefined, hasRowsRef.current);
    if (cached) {
      setData(cached);
      setLoading(false);
      setRefreshing(false);
      trackUsage("content:list-instant", brand);
    } else if (mode === "keep") {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const res = await fetch(url);
      const text = await res.text();
      if (seq !== requestSeq.current) return;
      const contentType = res.headers.get("content-type") || "";
      const looksJson = contentType.includes("application/json") || text.trim().startsWith("{");
      if (!looksJson) {
        console.error(`Content API returned HTTP ${res.status} (non-JSON response).`);
        // A remembered report beats an empty page when the refresh fails.
        if (!cached) setData(null);
        return;
      }
      const json = rehydrateReportAccounts(JSON.parse(text));
      if (res.ok) reportCache.set(url, json);
      setData(json);
    } catch (err) {
      console.error("Failed to fetch content:", err);
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [apiBase, brand, startDate, endDate, viewType, selectedPlatformKey, selectedAccountId, selectedPostType, selectedChannels, selectedFormat, selectedSource, selectedOrigin]);

  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  // content-list-fast M3: opened a post from here and came back → the table
  // scrolls to where you were and flashes that row.
  const [returnSpot, setReturnSpot] = useState<{ id: string; y: number } | null>(null);
  useEffect(() => {
    const href = window.location.pathname + window.location.search;
    const spot = takeReturnSpot(window.sessionStorage, brand, href, Date.now());
    if (spot) {
      setReturnSpot({ id: spot.id, y: spot.y });
      trackUsage("content:list-return", brand);
    }
  }, [brand]);
  const onOpenRow = useCallback(
    (id: string) => {
      saveReturnSpot(window.sessionStorage, brand, {
        id,
        y: window.scrollY,
        href: window.location.pathname + window.location.search,
        at: Date.now(),
      });
    },
    [brand],
  );

  return (
    <div className="space-y-6">
      {/* flex-wrap: on phones the "Other" pill drops below the title instead
          of squeezing beside it. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-foreground">Content</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">
            Browse and edit individual content items
          </p>
        </div>
        <SelectPill
          label="Other"
          value={activeView === "bangers" || activeView === "duplicates" ? activeView : "list"}
          options={[
            { value: "list", label: "All content" },
            { value: "bangers", label: "Top Bangers" },
            { value: "duplicates", label: "Potential duplicates" },
          ]}
          onChange={(v) => filters.set("view", v)}
        />
      </div>

      {activeView === "bangers" ? (
        <BangersView brand={brand} accounts={accounts} />
      ) : activeView === "duplicates" ? (
        <DuplicatesView brand={brand} />
      ) : (
      <>
      <FilterPills
        startDate={startDate}
        endDate={endDate}
        viewType={viewType}
        selectedPlatformKey={selectedPlatformKey}
        selectedAccountId={selectedAccountId}
        selectedPostType={selectedPostType}
        selectedChannels={selectedChannels}
        selectedFormat={selectedFormat}
        selectedSource={selectedSource}
        selectedOrigin={selectedOrigin}
        accounts={accounts}
        formats={data?.formats ?? []}
        offerNoFormat
        showViewType={false}
        onStartDateChange={(v) => filters.set("startDate", v)}
        onEndDateChange={(v) => filters.set("endDate", v)}
        onDateRangeChange={(s, e) => filters.setMany({ startDate: s, endDate: e })}
        onViewTypeChange={(v) => filters.set("viewType", v)}
        onScopeChange={(patch) => filters.setMany(patch)}
        onFormatChange={(v) => filters.set("format", v)}
        onSourceChange={(v) => filters.set("source", v)}
        onOriginChange={(v) => filters.set("origin", v)}
      />

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <div className="flex items-center gap-2 text-muted-foreground">
            <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            <span className="text-sm">Loading content...</span>
          </div>
        </div>
      ) : data ? (
        <div
          aria-busy={refreshing}
          className={refreshing ? "opacity-60 transition-opacity" : "transition-opacity"}
        >
        <PerformanceTable
          items={data.items}
          brand={brand}
          formats={data.formats}
          accounts={accounts}
          formatBars={data.formatBars}
          onPostCreated={fetchReport}
          returnSpot={returnSpot}
          onOpenRow={onOpenRow}
          sort={listSort}
          onSortChange={(next) => filters.setMany({ sort: next.key, dir: next.dir })}
          search={filters.values.q}
          onSearchChange={(v) => filters.set("q", v)}
        />
        </div>
      ) : (
        <div className="text-center py-20">
          <p className="text-muted-foreground text-sm">No data available.</p>
        </div>
      )}
      </>
      )}
    </div>
  );
}
