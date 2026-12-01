"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { Input } from "@/components/ui/input";
import { QueueTabKey } from "./queue-tab-key";
import { cn } from "@/lib/utils";
import { isNotionAuthoritative } from "@/lib/platform";
import { ActionPill, SelectPill } from "./filter-pills";
import { useFeatureFlags } from "@/components/clip-editor/use-feature-flags";
const HistoryQueueTable = dynamic(() => import("./history-queue-table").then((m) => m.HistoryQueueTable), { ssr: false });
const SpokeQueueTable = dynamic(() => import("./spoke-queue-table").then((m) => m.SpokeQueueTable), { ssr: false });
const RestoredDesignEditor = dynamic(() => import("@/components/design-editor/restored-design-editor").then((m) => m.RestoredDesignEditor), { ssr: false });
const RestoredClipEditor = dynamic(() => import("@/components/clip-editor/restored-clip-editor").then((m) => m.RestoredClipEditor), { ssr: false });
const RepostQueueTable = dynamic(() => import("./repost-queue-table").then((m) => m.RepostQueueTable), { ssr: false });
const CrossPostQueueTable = dynamic(() => import("./cross-post-queue-table").then((m) => m.CrossPostQueueTable), { ssr: false });
// Static import ON PURPOSE: this is the default tab — dynamic() suspends
// during SSR (fallback lands in the HTML instead of rows) and the page
// cannot paint content before hydration. The other four tables stay lazy;
// they only render behind tab clicks.
import { IdeaQueueTable } from "./idea-queue-table";
const ClearOlderIdeas = dynamic(() => import("./clear-older-ideas").then((m) => m.ClearOlderIdeas), { ssr: false });
import { buildChannelOptions, matchesChannel } from "@/lib/channel-options";
import type { ProductionItem } from "@/types";
import type { CrossPostCandidatesResult } from "@/lib/services/cross-post-candidates";
import type { ChannelReach } from "@/lib/channel-reach";
import type { RepostCandidatesResult } from "@/lib/services/repost-candidates";
import type { SpokeCandidatesResult } from "@/lib/services/spoke-candidates";
import type { QueueHistoryEvent } from "@/app/api/queue/history/route";
import { AutoCloseNotice } from "./auto-close-notice";
import { useUrlState } from "@/lib/hooks/use-url-state";
import { useRememberListUrl } from "@/lib/hooks/use-remember-list-url";
import { trackUsage } from "@/lib/usage/track";
import { fromWinningVideo, type PillarWin } from "@/lib/pillar-wins/rule";
import {
  QUEUE_AGE_DAYS,
  QUEUE_AGE_OPTIONS,
  isRecentIdea,
  olderHiddenFromCounts,
  type OlderIdeaCountsLike,
  matchesQueueAge,
  parseQueueAge,
  type QueueAge,
} from "@/lib/queue-age";

/** clips-win-by-video M2: the queue's Videos filter. */
const VIDEO_OPTIONS = [
  { value: "all", label: "All videos" },
  { value: "winning", label: "From winning videos" },
];

/** Queue tab discriminator.
 *
 *   - Static slots: "all" | "repurposed" | "spoke" | "cross_post" | "repost"
 *     | "history" — fixed Queue tabs that map 1:1 to a known sub-route.
 *   - Dynamic per-clippable-format slot: a string of the form
 *     `clip:<formatId>` — one for each `formats.is_clippable_format=true`
 *     row on the brand. Rendered as a tab labeled with the format's name
 *     (e.g. "Repackage Section w/ Hook", "X Quotables"). Replaces the
 *     legacy single "clip_ideas" tab.
 */

export type QueueSource =
  | "all"
  | "repurposed"
  | "spoke"
  | "cross_post"
  | "repost"
  | "history"
  | "newsletters"
  | `clip:${string}`;

export interface ClippableFormatTab {
  id: string;
  name: string;
  slug: string;
}

interface QueueViewProps {
  brand: string;
  /** SSR'd production-report items (JSON-roundtripped). When present the
   *  All tab paints immediately and the mount fetch is skipped; manual
   *  refreshes/mutations still refetch via fetchQueue(). */
  initialItems?: ProductionItem[];
  /** The SSR'd items are the server's last report while a rebuild runs
   *  (getProductionReportFast): swap in the fresh one a few seconds later. */
  initialStale?: boolean;
  /** The SSR'd report is recent-only (flag `queueRecentOnly`): Idea rows from
   *  the last 30 days, with the older ones as these counts. */
  initialOlderIdeas?: OlderIdeaCountsLike | null;
  /** The page resolved `queueRecentOnly` on the server — used until the
   *  client's flags load. */
  recentOnly?: boolean;
  initialSource: QueueSource;
  /** When initialSource is a `clip:<formatId>` value, this is the human-
   *  readable format name to filter rows by (matches `production_items.format`).
   *  Resolved server-side from the URL slug. */
  initialClipFormatFilter?: string | null;
  clippableFormats: ClippableFormatTab[];
  /** Show the Newsletters tab — only brands with a newsletter format
   *  (`listNewsletterFormats`) have one. Defaults to shown. */
  showNewsletters?: boolean;
  /** Format-name → format-id lookup for every format on the brand
   *  (clippable + non-clippable). Used by the Queue table to render the
   *  Format cell as a link to the format detail page. */
  formatNameToId?: Record<string, string>;
  /** Retained for back-compat with the page route; v2 doesn't expose any
   *  admin-only controls, so this is currently a no-op. */
  isAdmin?: boolean;
}

// `hint` = one sentence on what the tab holds, shown in the "?" key beside
// the Queue heading (QueueTabKey).
const STATIC_SOURCE_TABS = [
  { value: "all" as const, label: "All", slug: "", hint: "Everything in the queue" },
  // SPOKE suggestions — labeled "Suggested" since 2026-11-16 (was
  // "Repurposed"); the slug stays `repurposed` so links keep working.
  {
    value: "spoke" as const,
    label: "Suggested",
    slug: "repurposed",
    hint: "Recommended posts, not made yet",
  },
  {
    value: "repurposed" as const,
    label: "Triggered",
    slug: "triggered",
    hint: "Auto-made at a view goal: designs, videos, text",
  },
  // Per-clippable-format tabs get spliced in here at render time.
  // Every newsletter idea (post_type newsletter) — not a clippable format;
  // only on brands with a newsletter format (`showNewsletters`).
  { value: "newsletters" as const, label: "Newsletters", slug: "newsletters", hint: "Issues to draft" },
  {
    value: "cross_post" as const,
    label: "Cross-post",
    slug: "cross-post",
    hint: "Hot posts to share elsewhere",
  },
  { value: "repost" as const, label: "Repost", slug: "repost", hint: "Past hits to post again" },
  { value: "history" as const, label: "History", slug: "history", hint: "What left in the last 30 days" },
];

const CLIP_FORMAT_TAB_HINT = "AI-found clips, one tab per format";

export function QueueView({
  brand,
  initialItems,
  initialStale,
  initialOlderIdeas,
  recentOnly,
  initialSource,
  initialClipFormatFilter = null,
  clippableFormats = [],
  formatNameToId = {},
  showNewsletters = true,
  isAdmin: _isAdmin = false,
}: QueueViewProps) {
  // Per-format tabs spliced into the static set at the legacy "clip_ideas"
  // position. One entry per `is_clippable_format=true` format on the brand,
  // labeled by format name and routed under `/queue/<format-slug>`.
  const sourceTabs = useMemo(() => {
    const formatTabs = clippableFormats.map((f) => ({
      value: `clip:${f.id}` as QueueSource,
      label: f.name,
      slug: f.slug,
      hint: CLIP_FORMAT_TAB_HINT,
    }));
    // Splice after "Triggered" (index 2) and before "Cross-post".
    return [
      ...STATIC_SOURCE_TABS.slice(0, 3),
      ...formatTabs,
      ...STATIC_SOURCE_TABS.slice(3),
    ].filter((t) => showNewsletters || t.value !== "newsletters");
  }, [clippableFormats, showNewsletters]);

  // Lookup table: source value → the production_items.format string that
  // rows must match to belong in that tab. Only populated for clip-format
  // tabs; null for static tabs.
  const tabKeyEntries = useMemo(() => {
    const entries: { label: string; hint: string }[] = [];
    let clipEntryAdded = false;
    for (const tab of sourceTabs) {
      if (tab.hint === CLIP_FORMAT_TAB_HINT) {
        if (clipEntryAdded) continue;
        clipEntryAdded = true;
        entries.push({ label: "Clip tabs", hint: CLIP_FORMAT_TAB_HINT });
        continue;
      }
      entries.push({ label: tab.label, hint: tab.hint });
    }
    return entries;
  }, [sourceTabs, clippableFormats]);

  const clipFormatNameBySource = useMemo(() => {
    const map = new Map<QueueSource, string>();
    for (const f of clippableFormats) {
      map.set(`clip:${f.id}` as QueueSource, f.name);
    }
    return map;
  }, [clippableFormats]);

  const currentClipFormatName = (selectedSource: QueueSource): string | null =>
    clipFormatNameBySource.get(selectedSource) ?? null;
  void initialClipFormatFilter;
  const router = useRouter();
  // SSR path: the rows are the initial state, so the All tab is in the server
  // HTML and the mount fetch is skipped. (Before 2026-10-01 only the spinner
  // flag read `initialItems` — the rows were thrown away and re-fetched.)
  const [items, setItems] = useState<ProductionItem[]>(initialItems ?? []);
  const [loading, setLoading] = useState(!initialItems);
  // The queue route adds each target's 30-day reach to the candidates.
  const [crossPostData, setCrossPostData] = useState<
    (CrossPostCandidatesResult & { channelReach?: Record<string, ChannelReach> }) | null
  >(null);
  const [crossPostLoading, setCrossPostLoading] = useState(true);
  const [repostData, setRepostData] = useState<RepostCandidatesResult | null>(
    null
  );
  const [repostLoading, setRepostLoading] = useState(true);
  const [spokeData, setSpokeData] = useState<SpokeCandidatesResult | null>(null);
  const [spokeLoading, setSpokeLoading] = useState(true);
  const [historyEvents, setHistoryEvents] = useState<QueueHistoryEvent[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // Filter state lives in the URL so back-nav + shareable links work.
  // The active queue tab (`selectedSource`) is already URL-driven via the
  // route segment `[source]` — only the within-tab filters need lifting.
  const filters = useUrlState({
    q: { default: "", debounceMs: 250 },
    platform: { default: "all" },
    format: { default: "all" },
    pillar: { default: "all" },
    age: { default: "recent" },
    // clips-win-by-video M2: "winning" keeps only ideas cut from long videos
    // whose published clips beat the brand's usual clip (lib/pillar-wins).
    videos: { default: "all" },
  });
  const {
    q: search,
    platform: selectedPlatform,
    format: selectedFormat,
    pillar: selectedPillar,
    age: rawAge,
    videos: selectedVideos,
  } = filters.values;
  const [selectedSource, setSelectedSource] = useState<QueueSource>(
    initialSource
  );

  useEffect(() => {
    setSelectedSource(initialSource);
  }, [initialSource]);

  useRememberListUrl({ brand, listKey: "queue" });
  const flags = useFeatureFlags();
  // Age pill (flag `queueAge`, src/lib/queue-age.ts): off → every age, as before.
  const ageFilterOn = flags?.queueAge === true;
  const selectedAge: QueueAge = ageFilterOn ? parseQueueAge(rawAge) : "any";
  const [ageNow] = useState(() => Date.now());
  // Recent-only report (flag `queueRecentOnly`, clip-ideas-backlog M3): the
  // default "Last 30 days" view loads only recent Idea rows; Older / Any age
  // fetch the full report. `olderIdeas` non-null = the rows on hand are
  // recent-only and these are the counts of the rest.
  const recentFlag = flags
    ? flags.queueAge === true && flags.queueRecentOnly === true
    : recentOnly === true;
  const wantRecent = recentFlag && parseQueueAge(rawAge) === "recent";
  const [olderIdeas, setOlderIdeas] = useState<OlderIdeaCountsLike | null>(
    initialItems && initialOlderIdeas ? initialOlderIdeas : null
  );
  const reportUrl = `/api/reports/production?brand=${encodeURIComponent(brand)}${wantRecent ? "&ideas=recent" : ""}`;

  const fetchQueue = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(reportUrl);
      if (!res.ok) {
        console.error(`Queue API returned HTTP ${res.status}`);
        setItems([]);
        return;
      }
      const json = await res.json();
      setItems(json.items ?? []);
      setOlderIdeas(json.olderIdeas ?? null);
    } catch (err) {
      console.error("Failed to fetch queue:", err);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [reportUrl]);

  // Rows on hand are recent-only but the view now needs every age (Older /
  // Any age, or the flag turned off): load the full report. The other way
  // round needs nothing — the full report is a superset.
  const needFull = !wantRecent && olderIdeas !== null;
  useEffect(() => {
    // (Without SSR rows the mount effect already refetches on every URL change.)
    if (needFull && initialItems) void fetchQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needFull]);

  // The three candidate lists are served from a 2-minute server cache; after
  // an action here we ask for a fresh run (`fresh=1` also resets the cache).
  const fetchCrossPostQueue = useCallback(async (fresh = false) => {
    setCrossPostLoading(true);
    try {
      const res = await fetch(
        `/api/cross-post-queue?brand=${encodeURIComponent(brand)}${fresh ? "&fresh=1" : ""}`
      );
      if (!res.ok) {
        console.error(`Cross-post queue API returned HTTP ${res.status}`);
        setCrossPostData({
          items: [],
          brandAccounts: [],
          targetCommonality: {},
          stats: {
            rawCandidates: 0,
            droppedDismissed: 0,
            droppedBelowThreshold: 0,
            droppedAllTargetsCovered: 0,
            droppedNoCompatibleTarget: 0,
            autoAdmittedNewFormat: 0,
          },
          config: {
            candidateWindowDays: 21,
            cohortWindowDays: 90,
            percentile: 0.6,
            hotnessThreshold: 1.0,
          },
        });
        return;
      }
      const json = (await res.json()) as CrossPostCandidatesResult;
      setCrossPostData(json);
    } catch (err) {
      console.error("Failed to fetch cross-post queue:", err);
      setCrossPostData(null);
    } finally {
      setCrossPostLoading(false);
    }
  }, [brand]);

  useEffect(() => {
    if (initialItems) return; // already painted from the server
    fetchQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchQueue]);

  // Painted from a stale report: fetch the fresh one quietly (no spinner —
  // the rows on screen stay until it lands; a failure keeps them).
  useEffect(() => {
    if (!initialItems || !initialStale) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(reportUrl);
        if (!res.ok || cancelled) return;
        const json = await res.json();
        if (!cancelled && Array.isArray(json.items)) {
          setItems(json.items);
          setOlderIdeas(json.olderIdeas ?? null);
        }
      } catch {
        // keep the rows we have
      }
    }, 4_000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brand, initialStale]);

  useEffect(() => {
    void fetchCrossPostQueue(false);
  }, [fetchCrossPostQueue]);

  const fetchRepostQueue = useCallback(async (fresh = false) => {
    setRepostLoading(true);
    try {
      const res = await fetch(
        `/api/repost-queue?brand=${encodeURIComponent(brand)}${fresh ? "&fresh=1" : ""}`
      );
      if (!res.ok) {
        console.error(`Repost queue API returned HTTP ${res.status}`);
        setRepostData({
          items: [],
          stats: {
            rawCandidates: 0,
            droppedNonRepostablePlatform: 0,
            droppedOriginalOnPlatform: 0,
            droppedDismissed: 0,
            droppedPriorKilled: 0,
            droppedCooldown: 0,
            droppedPendingInFlight: 0,
            droppedNoCohort: 0,
            droppedBelowThreshold: 0,
          },
          config: {
            cohortPercentile: 0.75,
            hotnessThreshold: 1.5,
            minCohort: 5,
            minAgeDaysByPlatform: {},
            minAgeDaysDefault: 180,
            noOriginalRepostPlatforms: [],
            noRepostPlatforms: [],
          },
        });
        return;
      }
      const json = (await res.json()) as RepostCandidatesResult;
      setRepostData(json);
    } catch (err) {
      console.error("Failed to fetch repost queue:", err);
      setRepostData(null);
    } finally {
      setRepostLoading(false);
    }
  }, [brand]);

  useEffect(() => {
    void fetchRepostQueue(false);
  }, [fetchRepostQueue]);

  const fetchSpokeQueue = useCallback(async (fresh = false) => {
    setSpokeLoading(true);
    try {
      const res = await fetch(
        `/api/spoke-queue?brand=${encodeURIComponent(brand)}${fresh ? "&fresh=1" : ""}`
      );
      if (!res.ok) {
        console.error(`Spoke queue API returned HTTP ${res.status}`);
        setSpokeData({
          items: [],
          stats: {
            rawPillars: 0,
            rawFormats: 0,
            rawPairs: 0,
            droppedNoChannelCohort: 0,
            droppedNoChildFormats: 0,
            droppedInFlight: 0,
            droppedCooldown: 0,
            droppedBelowThreshold: 0,
            droppedDismissed: 0,
          },
          config: {
            pillarWindowDays: 730,
            channelCohortWindowDays: 365,
            formatCohortWindowDays: 90,
            pairSourceCohortWindowDays: 180,
            pairPubCooldownDays: 14,
            percentile: 0.6,
            minFormatHistory: 3,
            spokeThreshold: 1.0,
            // Match the v1.1 constants in spoke-candidates.ts. Only
            // relevant if the error-state config block is ever read, but
            // keeps the fallback honest.
            freshnessHalfLifeDays: 45,
            freshnessFloor: 0.15,
          },
        });
        return;
      }
      const json = (await res.json()) as SpokeCandidatesResult;
      setSpokeData(json);
    } catch (err) {
      console.error("Failed to fetch spoke queue:", err);
      setSpokeData(null);
    } finally {
      setSpokeLoading(false);
    }
  }, [brand]);

  useEffect(() => {
    void fetchSpokeQueue(false);
  }, [fetchSpokeQueue]);

  const fetchHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await fetch(
        `/api/queue/history?brand=${encodeURIComponent(brand)}`,
      );
      if (!res.ok) {
        console.error(`History API returned HTTP ${res.status}`);
        setHistoryEvents([]);
        return;
      }
      const json = await res.json();
      setHistoryEvents(json.events ?? []);
    } catch (err) {
      console.error("Failed to fetch queue history:", err);
      setHistoryEvents([]);
    } finally {
      setHistoryLoading(false);
      setHistoryLoaded(true);
    }
  }, [brand]);

  // Lazy-load history only when the user actually opens the tab.
  useEffect(() => {
    if (selectedSource === "history" && !historyLoaded) {
      void fetchHistory();
    }
  }, [selectedSource, historyLoaded, fetchHistory]);

  // Exclude long-form YouTube pillars — those live in Notion and don't belong
  // in the triage queue.
  const hsItems = items.filter((item) => !isNotionAuthoritative(item.postType));
  // The All / Original / Clip tabs show triage-Idea rows.
  // Cross-post is a separate live query of hot Published originals.
  // Repost is also a separate live query (v2) of elite evergreen
  // candidates — never has Idea rows itself, so it's filtered out of
  // the Idea pool here too.
  const ideaItems = hsItems.filter(
    (item) =>
      item.status === "Idea" &&
      item.sourceType !== "cross_post" &&
      item.sourceType !== "repost"
  );

  const platformOptions = useMemo(
    () => buildChannelOptions(ideaItems),
    [ideaItems]
  );

  const formatOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of ideaItems) {
      if (item.format) set.add(item.format);
    }
    return [
      { value: "all", label: "All formats" },
      ...Array.from(set)
        .sort((a, b) => a.localeCompare(b))
        .map((f) => ({ value: f, label: f })),
    ];
  }, [ideaItems]);

  const query = search.trim().toLowerCase();

  // Long videos whose published clips beat the brand's usual clip: the
  // table's "clips N× usual" chip (M1) and the Videos filter (M2). Null while
  // loading; fail-soft to {} (no chip, filter hidden).
  const [pillarWins, setPillarWins] = useState<Record<string, PillarWin> | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/reports/pillar-wins?brand=${encodeURIComponent(brand)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setPillarWins(d?.wins ?? {});
      })
      .catch(() => {
        if (!cancelled) setPillarWins({});
      });
    return () => {
      cancelled = true;
    };
  }, [brand]);
  const winningOnly = selectedVideos === "winning" && pillarWins !== null;

  const baseFilteredAnyAge = ideaItems.filter((item) => {
    if (!matchesChannel(item, selectedPlatform)) return false;
    if (winningOnly && !fromWinningVideo(item, pillarWins)) return false;
    if (selectedFormat !== "all") {
      if (item.format !== selectedFormat) return false;
    }
    if (query) {
      const haystack = [
        item.title,
        item.format,
        item.platform?.join(" "),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
  const baseFiltered =
    selectedAge === "any"
      ? baseFilteredAnyAge
      : baseFilteredAnyAge.filter((item) => matchesQueueAge(item.createdAt, selectedAge, ageNow));

  // Cross-post candidates filtered by the same channel/format/search controls.
  const crossPostFiltered = useMemo(() => {
    const candidates = crossPostData?.items ?? [];
    return candidates.filter((c) => {
      if (
        !matchesChannel(
          { accountId: c.account.id, postType: c.postType, account: c.account },
          selectedPlatform
        )
      )
        return false;
      if (selectedFormat !== "all" && c.format !== selectedFormat) return false;
      if (query) {
        const haystack = [c.title, c.format, c.account.handle]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [crossPostData, selectedPlatform, selectedFormat, query]);

  // Repost v2 candidates — same filter ergonomics as the cross-post tab.
  const repostFiltered = useMemo(() => {
    const candidates = repostData?.items ?? [];
    return candidates.filter((c) => {
      if (
        !matchesChannel(
          { accountId: c.account.id, postType: c.postType, account: c.account },
          selectedPlatform
        )
      )
        return false;
      if (selectedFormat !== "all" && c.format !== selectedFormat) return false;
      if (query) {
        const haystack = [c.title, c.format, c.account.handle]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [repostData, selectedPlatform, selectedFormat, query]);

  // Pillar picker for the SPOKE tab — one option per distinct pillar
  // video in the candidate list, alphabetical by title.
  const pillarOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const c of spokeData?.items ?? []) {
      if (!byId.has(c.pillar.id)) {
        byId.set(c.pillar.id, c.pillar.title ?? "Untitled pillar");
      }
    }
    return [
      { value: "all", label: "All pillars" },
      ...Array.from(byId, ([value, label]) => ({ value, label })).sort(
        (a, b) => a.label.localeCompare(b.label)
      ),
    ];
  }, [spokeData]);

  // SPOKE (pillar × format) candidates — filtered by channel (the pillar's
  // YouTube account), pillar, format, and free-text search across pillar
  // title + format + channel handle.
  const spokeFiltered = useMemo(() => {
    const candidates = spokeData?.items ?? [];
    return candidates.filter((c) => {
      if (
        !matchesChannel(
          {
            accountId: c.pillar.account.id,
            postType: "youtube_long",
            account: c.pillar.account,
          },
          selectedPlatform
        )
      )
        return false;
      if (selectedPillar !== "all" && c.pillar.id !== selectedPillar) {
        return false;
      }
      if (selectedFormat !== "all" && c.format.name !== selectedFormat) {
        return false;
      }
      if (query) {
        const haystack = [
          c.pillar.title,
          c.format.name,
          c.pillar.account.handle,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [spokeData, selectedPlatform, selectedPillar, selectedFormat, query]);

  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: 0,
      repurposed: 0,
      spoke: 0,
      cross_post: 0,
      repost: 0,
      history: 0,
      newsletters: 0,
    };
    // One counter slot per dynamic clip-format tab.
    for (const f of clippableFormats) {
      counts[`clip:${f.id}`] = 0;
    }
    // Build a quick format-name → source-key map so we can bucket rows
    // into their per-format tab in one pass.
    const formatNameToSource = new Map<string, string>();
    for (const f of clippableFormats) {
      formatNameToSource.set(f.name, `clip:${f.id}`);
    }
    for (const item of baseFiltered) {
      counts.all += 1;
      if (item.postType === "newsletter") counts.newsletters += 1;
      const source = item.sourceType ?? "original";
      if (source === "cross_post" || source === "repost") continue;
      // Repurposed rows fork on whether a clip-idea is attached AND its
      // format has a clip tab (is clippable):
      //   - Yes → the row's format-specific clip tab (matched by name).
      //   - No → "Triggered" — incl. a triggered row the clip editor has
      //     linked a clip to (Share The BIG IDEA, not clippable), so
      //     opening it doesn't make it vanish from the tab.
      if (source === "repurposed") {
        const key = item.sourceClipIdeaId && item.format ? formatNameToSource.get(item.format) : undefined;
        if (key) counts[key] = (counts[key] ?? 0) + 1;
        else counts.repurposed += 1;
      }
    }
    counts.cross_post = crossPostFiltered.length;
    counts.repost = repostFiltered.length;
    counts.spoke = spokeFiltered.length;
    counts.history = historyEvents.length;
    return counts;
  }, [
    baseFiltered,
    crossPostFiltered,
    repostFiltered,
    spokeFiltered,
    historyEvents,
    clippableFormats,
  ]);

  const clipFormatNames = new Set(clippableFormats.map((f) => f.name));
  const inSelectedTab = (item: ProductionItem): boolean => {
    if (selectedSource === "all") return true;
    if (selectedSource === "newsletters") return item.postType === "newsletter";
    const source = item.sourceType ?? "original";
    // Triggered tab: repurposed rows that don't belong to a clip tab.
    if (selectedSource === "repurposed") {
      return source === "repurposed" && !(item.sourceClipIdeaId && item.format && clipFormatNames.has(item.format));
    }
    // Per-format clip tabs: filter by clip-idea presence AND format name.
    const formatNameForTab = currentClipFormatName(selectedSource);
    if (formatNameForTab) {
      return (
        source === "repurposed" &&
        !!item.sourceClipIdeaId &&
        item.format === formatNameForTab
      );
    }
    return source === selectedSource;
  };
  const filtered = baseFiltered.filter(inSelectedTab);
  // Older rows the default "Last 30 days" view leaves out of this tab — named
  // in one quiet line under the table so nothing disappears silently.
  const olderHidden =
    selectedAge !== "recent"
      ? 0
      : olderIdeas
        ? (olderHiddenFromCounts(olderIdeas, {
            tab:
              selectedSource === "all"
                ? "all"
                : currentClipFormatName(selectedSource)
                  ? { clipFormat: currentClipFormatName(selectedSource)! }
                  : "other",
            format: selectedFormat,
            filtered: selectedPlatform !== "all" || !!query || winningOnly,
          }) ?? 0)
        : baseFilteredAnyAge.filter((item) => !isRecentIdea(item.createdAt, ageNow) && inSelectedTab(item)).length;
  // "Kill all older ideas" (flag `queueClearOlder`, src/lib/queue-clear-older.ts):
  // only on the Older view of one brand, on the All tab or a clip-format tab,
  // with no channel/search filter — so the server's scope (brand + format,
  // older than 30 days) is exactly what the table shows.
  const clearOlderFormat =
    currentClipFormatName(selectedSource) ?? (selectedFormat !== "all" ? selectedFormat : null);
  const showClearOlder =
    flags?.queueClearOlder === true &&
    selectedAge === "older" &&
    brand !== "all" &&
    selectedPlatform === "all" &&
    !query &&
    (selectedSource === "all" || !!currentClipFormatName(selectedSource)) &&
    filtered.length > 0;
  const setAge = (v: string) => {
    filters.set("age", v);
    trackUsage(`queue:age:${v}`, brand);
  };

  const isCrossPostTab = selectedSource === "cross_post";
  const isHistoryTab = selectedSource === "history";
  const isRepostTab = selectedSource === "repost";
  const isSpokeTab = selectedSource === "spoke";

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-foreground">
            Queue
            <span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">
              {isHistoryTab
                ? historyEvents.length
                : isCrossPostTab
                  ? crossPostFiltered.length
                  : isRepostTab
                    ? repostFiltered.length
                    : isSpokeTab
                      ? spokeFiltered.length
                      : filtered.length}
            </span>
            <QueueTabKey entries={tabKeyEntries} />
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">
            {isHistoryTab
              ? "Items that have left the queue in the last 30 days."
              : isCrossPostTab
                ? "High-performing posts from the last 21 days — pick where to cross-post."
                : isRepostTab
                  ? "Elite evergreen — past hits that beat their format on this channel by ≥1.5× the top quartile."
                  : isSpokeTab
                    ? "Posts we recommend making from your best-performing videos. Nothing is created until you open one."
                    : "Triage new ideas — assign an editor or kill."}
          </p>
        </div>
        <Input
          type="search"
          value={search}
          onChange={(e) => filters.set("q", e.target.value)}
          placeholder="Search title, format, channel…"
          className="h-8 w-48 sm:w-72 text-xs"
        />
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-border">
        {sourceTabs.map((tab) => {
          const active = selectedSource === tab.value;
          const count = sourceCounts[tab.value] ?? 0;
          const href = tab.slug
            ? `/${brand}/queue/${tab.slug}`
            : `/${brand}/queue`;
          // History is read-only and sits apart from the triage tabs — push
          // it to the right with a small left margin and a more muted
          // baseline color so it reads as a side trip, not a queue source.
          const isHistory = tab.value === "history";
          return (
            <button
              key={tab.value}
              type="button"
              onClick={() => {
                setSelectedSource(tab.value);
                router.push(href);
              }}
              className={cn(
                "inline-flex items-center gap-1.5 px-3 h-9 -mb-px border-b-2 text-sm transition-colors cursor-pointer",
                isHistory && "ml-auto text-xs",
                active
                  ? "border-foreground text-foreground font-medium"
                  : isHistory
                  ? "border-transparent text-muted-foreground/70 hover:text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{tab.label}</span>
              {!isHistory && (
                <span
                  className={cn(
                    "tabular-nums text-xs",
                    active
                      ? "text-muted-foreground"
                      : "text-muted-foreground/70",
                  )}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
        {/* Newsletters (flag `newsletterDrafter`): the upcoming-issues board lives here, not in the nav — on the Newsletters tab only. */}
        {flags?.newsletterDrafter && brand !== "all" && selectedSource === "newsletters" && (
          <ActionPill
            variant="tab"
            label="Other"
            actions={[{ label: "See all upcoming newsletters", onSelect: () => router.push(`/${brand}/newsletters`) }]}
          />
        )}
      </div>

      {!isHistoryTab && (
        <div className="flex flex-wrap items-center gap-2">
          <SelectPill
            label="Channel"
            value={selectedPlatform}
            options={platformOptions}
            onChange={(v) => filters.set("platform", v)}
          />
          <SelectPill
            label="Format"
            value={selectedFormat}
            options={formatOptions}
            onChange={(v) => filters.set("format", v)}
          />
          {ageFilterOn && !isCrossPostTab && !isRepostTab && !isSpokeTab && (
            <SelectPill
              label="Age"
              value={selectedAge}
              options={QUEUE_AGE_OPTIONS}
              onChange={setAge}
            />
          )}
          {!isCrossPostTab && !isRepostTab && !isSpokeTab && brand !== "all" &&
            (selectedVideos === "winning" || (pillarWins && Object.keys(pillarWins).length > 0)) && (
            <SelectPill
              label="Videos"
              value={selectedVideos === "winning" ? "winning" : "all"}
              options={VIDEO_OPTIONS}
              onChange={(v) => {
                filters.set("videos", v);
                if (v === "winning") trackUsage("queue:pillar-wins:filter", brand);
              }}
            />
          )}
          {isSpokeTab && (
            <SelectPill
              label="Pillar"
              value={selectedPillar}
              options={pillarOptions}
              onChange={(v) => filters.set("pillar", v)}
              contentClassName="w-96"
            />
          )}
        </div>
      )}

      {isHistoryTab ? (
        <>
        <AutoCloseNotice brand={brand} onUndone={() => { void fetchHistory(); void fetchQueue(); }} />
        <HistoryQueueTable
          events={historyEvents}
          brand={brand}
          loading={historyLoading}
          emptyMessage="Nothing has moved through the queue in the last 30 days."
        />
        </>
      ) : isCrossPostTab ? (
        crossPostLoading ? (
          <LoadingPanel label="Loading hot posts…" />
        ) : (
          <CrossPostQueueTable
            items={crossPostFiltered}
            brandAccounts={crossPostData?.brandAccounts ?? []}
            targetCommonality={crossPostData?.targetCommonality}
            channelReach={crossPostData?.channelReach}
            brand={brand}
            emptyMessage={
              query ||
              selectedPlatform !== "all" ||
              selectedFormat !== "all"
                ? "No hot posts match the current filters."
                : "Nothing hot in the last 21 days. Check back tomorrow."
            }
            onMutate={() => void fetchCrossPostQueue(true)}
          />
        )
      ) : isRepostTab ? (
        repostLoading ? (
          <LoadingPanel label="Loading evergreen candidates…" />
        ) : (
          <RepostQueueTable
            items={repostFiltered}
            brand={brand}
            emptyMessage={
              query ||
              selectedPlatform !== "all" ||
              selectedFormat !== "all"
                ? "No evergreen candidates match the current filters."
                : "No elite evergreen right now. The bar is high — give it time as more cohort data lands."
            }
            onMutate={() => void fetchRepostQueue(true)}
          />
        )
      ) : isSpokeTab ? (
        spokeLoading ? (
          <LoadingPanel label="Running SPOKE algorithm…" />
        ) : (
          <>
          <RestoredDesignEditor brand={brand} onDone={() => void fetchSpokeQueue(true)} />
          <RestoredClipEditor brand={brand} onDone={() => void fetchSpokeQueue(true)} />
          <SpokeQueueTable
            items={spokeFiltered}
            brand={brand}
            emptyMessage={
              query ||
              selectedPlatform !== "all" ||
              selectedPillar !== "all" ||
              selectedFormat !== "all"
                ? "No SPOKE candidates match the current filters."
                : "No SPOKE candidates above the bar right now. Pillars need to clear their channel's typical performance to surface."
            }
            onMutate={() => void fetchSpokeQueue(true)}
          />
          </>
        )
      ) : loading ? (
        <LoadingPanel label="Loading queue…" />
      ) : (
        <>
        <IdeaQueueTable
          items={filtered}
          pillarWins={pillarWins ?? {}}
          brand={brand}
          formatNameToId={formatNameToId}
          emptyMessage={
            selectedAge === "recent" && olderHidden > 0 && !query
              ? `No ideas from the last ${QUEUE_AGE_DAYS} days here.`
              : winningOnly && !query && selectedPlatform === "all" && selectedFormat === "all" && selectedSource === "all"
                ? "No ideas left from videos whose clips are winning."
                : query ||
            winningOnly ||
            selectedPlatform !== "all" ||
            selectedFormat !== "all" ||
            selectedSource !== "all"
              ? "No ideas match the current filters."
              : "Nothing to triage — the queue is empty."
          }
          onMutate={fetchQueue}
        />
        {olderHidden > 0 && (
          <p className="text-xs text-muted-foreground">
            {olderHidden.toLocaleString()} older idea{olderHidden === 1 ? "" : "s"} not shown ·{" "}
            <button
              type="button"
              onClick={() => setAge("older")}
              className="underline underline-offset-2 hover:text-foreground cursor-pointer"
            >
              Show older
            </button>
          </p>
        )}
        {showClearOlder && (
          <p className="text-xs text-muted-foreground">
            <ClearOlderIdeas brand={brand} format={clearOlderFormat} onDone={fetchQueue} />
          </p>
        )}
        </>
      )}
    </div>
  );
}

function LoadingPanel({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center py-20">
      <div className="flex items-center gap-2 text-muted-foreground">
        <svg
          className="animate-spin h-4 w-4"
          viewBox="0 0 24 24"
          fill="none"
        >
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="4"
          />
          <path
            className="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
          />
        </svg>
        <span className="text-sm">{label}</span>
      </div>
    </div>
  );
}
