"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { isNotionAuthoritative } from "@/lib/platform";
import { statusClassFromToken } from "@/lib/badge-colors";
import {
  ProductionPipelineTable,
  type SortDir,
  type SortKey,
} from "./production-pipeline-table";
import { SelectPill } from "./filter-pills";
import { personDisplay } from "./user-chip";
import { buildChannelOptions, matchesChannel } from "@/lib/channel-options";
import type { ProductionItem } from "@/types";
import { useUrlState } from "@/lib/hooks/use-url-state";
import { useRememberListUrl } from "@/lib/hooks/use-remember-list-url";
import { readNextRows } from "@/lib/my-work/next-rows";
import { ProductionListKeys, ProductionPeek, rowAfter } from "./production-peek";
import { applyTrail, onListOpened, readLanded } from "@/lib/publish/open-next-trail";
import { onBounce, readHabit, saveHabit } from "@/lib/publish/landing-habit";
import { trackUsage } from "@/lib/usage/track";
import { waitBucket } from "@/lib/usage/wait-bucket";
import { ReportCache } from "@/lib/content-list/report-cache";
import { onlyWaiting, WAITING_AFTER_DAYS } from "@/lib/production/waiting";
import { editorFilterMark, rowsPerEditor, withCount } from "@/lib/production/editor-filter";
import {
  FOLDED_STORAGE_KEY,
  FOLD_MARK,
  UNFOLD_MARK,
  foldedFor,
  setFolded,
  showFolded,
} from "@/lib/production/folded-groups";
import { ChevronRightIcon } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

// Survives client-side navigation: coming back from a post shows the list at
// once and refreshes it quietly. Every status change clears the server's
// report cache, so the refetch that follows a change is the slow one (1.5-6s)
// — exactly the moment someone returns to the list. Keyed by brand.
const pipelineCache = new ReportCache<ProductionItem[]>();
// A `stale: true` report is asked for again after this long, at most this often.
const STALE_RETRY_MS = 4_000;
const STALE_RETRY_MAX = 2;

interface ProductionViewProps {
  brand: string;
  /** UUID of the currently logged-in user. Drives the "Just me" editor
   *  filter pin. Null if the page somehow renders without a session. */
  currentUserId: string | null;
}

interface AssignableUser {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

/** Tiny avatar for the editor filter dropdown — matches the size of the
 *  PlatformIcon used in the other filter pills (12-18px range). */
function EditorAvatar({ user }: { user: AssignableUser }) {
  const { initials, colorClass } = personDisplay(user);
  if (user.avatarUrl) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={user.avatarUrl}
        alt=""
        className="w-4 h-4 rounded-full object-cover shrink-0 bg-accent"
        referrerPolicy="no-referrer"
      />
    );
  }
  return (
    <span
      className={`w-4 h-4 rounded-full flex items-center justify-center font-semibold shrink-0 text-[8px] ${colorClass}`}
    >
      {initials}
    </span>
  );
}

type PipelineStatus = {
  id: string;
  name: string;
  color: string;
  position: number;
};

// Fallback list, used only if the API call fails. Late-stage first so the
// view leads with what's almost done. Long-form YouTube pillars are
// excluded — those live in Notion (filtered via isNotionAuthoritative
// below). Idea-stage triage moved to /[brand]/queue.
const FALLBACK_PIPELINE_STATUSES: PipelineStatus[] = [
  { id: "fb-rtp", name: "Ready To Publish", color: "pink", position: 3 },
  { id: "fb-r", name: "Review", color: "yellow", position: 2 },
  { id: "fb-a", name: "Assigned", color: "pink", position: 1 },
];

const SOURCES = [
  { value: "all", label: "All sources" },
  { value: "original", label: "Original" },
  { value: "repost", label: "Repost" },
  { value: "cross_post", label: "Cross-post" },
];

// Encoded as `<key>:<dir>` so the SelectPill (string-typed) can drive the
// lifted sort state for every status table at once. "default" = preserve
// API order; the other options surface the most useful sorts up front.
// Clicking a column header inside any table updates the same lifted
// state, so the pill stays in sync.
const SORT_OPTIONS = [
  { value: "default", label: "Default" },
  { value: "created:desc", label: "Created (newest)" },
  { value: "created:asc", label: "Created (oldest)" },
  { value: "views:desc", label: "Est. views (high → low)" },
  { value: "views:asc", label: "Est. views (low → high)" },
  { value: "editor:asc", label: "Editor (A → Z)" },
];

function decodeSort(value: string): {
  key: SortKey | null;
  dir: SortDir;
} {
  if (value === "default") return { key: null, dir: "asc" };
  const [keyPart, dirPart] = value.split(":");
  const key = keyPart as SortKey;
  const dir: SortDir = dirPart === "asc" ? "asc" : "desc";
  return { key, dir };
}

function encodeSort(key: SortKey | null, dir: SortDir): string {
  if (!key) return "default";
  return `${key}:${dir}`;
}

// "· 5 waiting 3d+" beside a status group's count: a quiet link that narrows
// the list to the posts stuck in that hand-off (and back). Renders nothing
// when no row in the group is stuck, so most headers stay as they were.
function WaitingToggle({
  count,
  active,
  onToggle,
}: {
  count: number;
  active: boolean;
  onToggle: () => void;
}) {
  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={active}
      data-testid="waiting-toggle"
      title={
        active
          ? "Show every post again"
          : `Show only the posts that have sat here ${WAITING_AFTER_DAYS}+ days`
      }
      className="text-xs text-amber-700 dark:text-amber-400 hover:underline underline-offset-2"
    >
      · {count} waiting {WAITING_AFTER_DAYS}d+{active ? " — show all" : ""}
    </button>
  );
}

export function ProductionView({ brand, currentUserId }: ProductionViewProps) {
  const [items, setItems] = useState<ProductionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [pipelineStatuses, setPipelineStatuses] = useState<PipelineStatus[]>(
    FALLBACK_PIPELINE_STATUSES
  );
  const [users, setUsers] = useState<AssignableUser[]>([]);

  // Filter + sort state lives in the URL so back-navigation + shareable
  // links work. `q` is debounced so typing in the search box doesn't push
  // a history entry per keystroke. Sort uses a single encoded "key:dir"
  // string to keep the URL tidy.
  const filters = useUrlState({
    q: { default: "", debounceMs: 250 },
    platform: { default: "all" },
    format: { default: "all" },
    source: { default: "all" },
    editor: { default: "all" },
    sort: { default: "default" }, // "default" = no explicit sort
    // "1" = only posts stuck in a hand-off status 3+ days (lib/production/waiting).
    waiting: { default: "" },
  });
  const {
    q: search,
    platform: selectedPlatform,
    format: selectedFormat,
    source: selectedSource,
    editor: selectedEditor,
    sort: sortValue,
    waiting: waitingParam,
  } = filters.values;
  const waitingOnly = waitingParam === "1";
  const { key: sortKey, dir: sortDir } = decodeSort(sortValue);

  useRememberListUrl({ brand, listKey: "production" });

  // The row peek (production-run M4); the list keys move it.
  const [peekId, setPeekId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // Rows the content page's next card just offered (lib/my-work/next-rows).
  const [nextIds, setNextIds] = useState<ReadonlySet<string>>(() => new Set());
  // Status groups this browser keeps folded on this brand (lib/production/
  // folded-groups). Read after mount: localStorage isn't there on the server.
  const [folded, setFoldedState] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    try {
      setFoldedState(foldedFor(window.localStorage.getItem(FOLDED_STORAGE_KEY), brand));
    } catch {
      setFoldedState(new Set());
    }
  }, [brand]);
  const toggleFold = useCallback(
    (status: string) => {
      const fold = !folded.has(status);
      trackUsage(fold ? FOLD_MARK : UNFOLD_MARK, brand);
      const next = new Set(folded);
      if (fold) next.add(status);
      else next.delete(status);
      setFoldedState(next);
      try {
        const raw = window.localStorage.getItem(FOLDED_STORAGE_KEY);
        window.localStorage.setItem(FOLDED_STORAGE_KEY, setFolded(raw, brand, status, fold));
      } catch {
        // Private mode / storage full: folded for this visit only.
      }
    },
    [folded, brand],
  );
  useEffect(() => {
    setNextIds(new Set(readNextRows()));
  }, []);
  // Back here seconds after "Then open next" landed on a post: a bounce
  // (publish-one-trip M5, open-next-trail.ts).
  useEffect(() => {
    const mark = applyTrail(onListOpened(readLanded(), Date.now()));
    if (mark) trackUsage(mark, brand);
    // Enough of these in a row and Publish lands here instead (M7).
    if (mark === "publish:open-next:back-to-list") saveHabit(onBounce(readHabit()));
  }, [brand]);
  const showsNextRow = !loading && items.some((i) => nextIds.has(i.id));
  useEffect(() => {
    if (showsNextRow) trackUsage("production:next-row", brand);
  }, [showsNextRow, brand]);

  const toggleSort = useCallback(
    (key: SortKey) => {
      // Default direction for a freshly-clicked column: desc for
      // numerics (views, created), asc for text. Toggle on repeat clicks.
      const current = decodeSort(filters.values.sort);
      let nextDir: SortDir;
      if (current.key === key) {
        nextDir = current.dir === "asc" ? "desc" : "asc";
      } else {
        nextDir = key === "views" || key === "created" ? "desc" : "asc";
      }
      filters.set("sort", encodeSort(key, nextDir));
    },
    [filters],
  );

  // Bumped per request so a slow, older response can't overwrite a newer one
  // (switching brands quickly).
  const requestSeq = useRef(0);
  const staleRetries = useRef(0);
  const staleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fetchPipelineRef = useRef<(() => Promise<void>) | undefined>(undefined);
  useEffect(() => () => clearTimeout(staleTimer.current), []);

  const fetchPipeline = useCallback(async () => {
    clearTimeout(staleTimer.current);
    const seq = ++requestSeq.current;
    const cached = pipelineCache.get(brand);
    if (cached) {
      setItems(cached);
      setLoading(false);
      trackUsage("production:list-instant", brand);
    } else {
      setLoading(true);
    }
    const startedAt = performance.now();
    try {
      const res = await fetch(
        `/api/reports/production?brand=${encodeURIComponent(brand)}&excludeIdea=true`
      );
      if (seq !== requestSeq.current) return;
      if (!res.ok) {
        console.error(`Production API returned HTTP ${res.status}`);
        // A remembered list beats an empty page when the refresh fails.
        if (!cached) setItems([]);
        return;
      }
      const json = await res.json();
      if (seq !== requestSeq.current) return;
      const fresh: ProductionItem[] = json.items ?? [];
      pipelineCache.set(brand, fresh);
      setItems(fresh);
      // The wait people feel: only when nothing was on screen (no remembered
      // list) and this isn't one of the quiet stale re-asks. Read by the
      // production-instant project — GlitchTip can't tell us this.
      if (!cached && staleRetries.current === 0) {
        trackUsage(`production:wait:${waitBucket(performance.now() - startedAt)}`, brand);
      }
      if (json.stale) trackUsage("production:served-stale", brand);
      // The server answered with its last report while a rebuild runs
      // (services/production-report.ts → getProductionReportFast): ask again
      // shortly, at most twice in a row.
      if (json.stale && staleRetries.current < STALE_RETRY_MAX) {
        staleRetries.current += 1;
        staleTimer.current = setTimeout(() => void fetchPipelineRef.current?.(), STALE_RETRY_MS);
      } else {
        staleRetries.current = 0;
      }
    } catch (err) {
      console.error("Failed to fetch production pipeline:", err);
      if (!cached && seq === requestSeq.current) setItems([]);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [brand]);

  useEffect(() => {
    fetchPipelineRef.current = fetchPipeline;
    staleRetries.current = 0;
    fetchPipeline();
  }, [fetchPipeline]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/users/assignable");
        if (!res.ok) return;
        const json = await res.json();
        if (cancelled) return;
        setUsers(json.users ?? []);
      } catch {
        // Editor filter falls back to the implicit list derived from
        // pipeline rows themselves (see editorOptions below).
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(
          `/api/brand-statuses?brand=${encodeURIComponent(
            brand
          )}&pipelineOnly=1`
        );
        if (!res.ok) return;
        const json = await res.json();
        if (cancelled) return;
        // Sort by position descending so late-stage statuses (Ready To
        // Publish) surface at the top — this view answers "what's almost
        // done?", not "what's earliest in the pipeline?".
        const list: PipelineStatus[] = (json.statuses ?? [])
          .map((s: PipelineStatus) => ({
            id: s.id,
            name: s.name,
            color: s.color,
            position: s.position,
          }))
          .sort(
            (a: PipelineStatus, b: PipelineStatus) => b.position - a.position
          );
        if (list.length > 0) setPipelineStatuses(list);
      } catch {
        // Keep the fallback statuses on any failure.
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [brand]);

  const pipelineNameSet = useMemo(
    () => new Set(pipelineStatuses.map((s) => s.name)),
    [pipelineStatuses]
  );
  const hsItems = items.filter((item) => !isNotionAuthoritative(item.postType));
  const pipelineCandidates = hsItems.filter(
    (item) => item.status && pipelineNameSet.has(item.status)
  );

  const platformOptions = useMemo(
    () => buildChannelOptions(pipelineCandidates),
    [pipelineCandidates]
  );

  const formatOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of pipelineCandidates) {
      if (item.format) set.add(item.format);
    }
    return [
      { value: "all", label: "All formats" },
      ...Array.from(set)
        .sort((a, b) => a.localeCompare(b))
        .map((f) => ({ value: f, label: f })),
    ];
  }, [pipelineCandidates]);

  // Editor pill: "All editors", then "Just me" (current user, pinned),
  // then everyone else who actually has at least one row in the pipeline,
  // sorted by name. Filtering the dropdown to active editors keeps it from
  // ballooning past the team — when the user wants someone who doesn't
  // currently appear in the queue, they can search by name.
  const editorOptions = useMemo(() => {
    const usersById = new Map(users.map((u) => [u.id, u]));
    // Each name carries how many rows that person holds ("Just me · 3").
    const counts = rowsPerEditor(pipelineCandidates);
    const activeEditorIds = new Set(counts.keys());

    const opts: { value: string; label: string; icon?: React.ReactNode }[] = [
      { value: "all", label: "All editors" },
    ];

    const me = currentUserId ? usersById.get(currentUserId) ?? null : null;
    if (me) {
      opts.push({
        value: me.id,
        label: withCount("Just me", counts.get(me.id)),
        icon: <EditorAvatar user={me} />,
      });
    }

    const rest = users
      .filter((u) => u.id !== currentUserId && activeEditorIds.has(u.id))
      .sort((a, b) => {
        const an = (a.name ?? a.email).toLowerCase();
        const bn = (b.name ?? b.email).toLowerCase();
        return an.localeCompare(bn);
      });
    for (const u of rest) {
      opts.push({
        value: u.id,
        label: withCount(u.name ?? u.email, counts.get(u.id)),
        icon: <EditorAvatar user={u} />,
      });
    }

    return opts;
  }, [users, currentUserId, pipelineCandidates]);

  const query = search.trim().toLowerCase();
  const matchesQuery = (item: ProductionItem): boolean => {
    if (!query) return true;
    const title = item.title?.toLowerCase() ?? "";
    const format = item.format?.toLowerCase() ?? "";
    const platforms = item.platform?.join(" ").toLowerCase() ?? "";
    return (
      title.includes(query) ||
      format.includes(query) ||
      platforms.includes(query)
    );
  };

  const filteredItems = pipelineCandidates.filter((item) => {
    if (!matchesChannel(item, selectedPlatform)) return false;
    if (selectedFormat !== "all") {
      if (item.format !== selectedFormat) return false;
    }
    if (selectedSource !== "all") {
      const source = item.sourceType ?? "original";
      if (source !== selectedSource) return false;
    }
    if (selectedEditor !== "all") {
      if (item.editorUserId !== selectedEditor) return false;
    }
    return matchesQuery(item);
  });
  // Group headers count the stuck rows under the other filters; the toggle
  // then narrows the list to just them.
  const now = Date.now();
  const waitingIds = new Set(onlyWaiting(filteredItems, now).map((i) => i.id));
  const pipelineItems = waitingOnly
    ? filteredItems.filter((i) => waitingIds.has(i.id))
    : filteredItems;
  const toggleWaiting = () => {
    if (!waitingOnly) trackUsage("production:waiting-filter");
    filters.set("waiting", waitingOnly ? "" : "1");
  };

  const byStatus = new Map<string, ProductionItem[]>();
  for (const s of pipelineStatuses) byStatus.set(s.name, []);
  for (const item of pipelineItems) {
    const bucket = item.status ? byStatus.get(item.status) : null;
    if (bucket) bucket.push(item);
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-foreground">
            In Production
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1 flex items-center gap-1.5">
            Track content moving through the pipeline.
            <Popover>
              <PopoverTrigger className="inline-flex items-center gap-1 text-primary hover:text-primary/80 transition-colors">
                <svg
                  className="w-3.5 h-3.5 shrink-0"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <path
                    fillRule="evenodd"
                    d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-2.5a.75.75 0 0 1 .75.75v5a.75.75 0 0 1-1.5 0v-5A.75.75 0 0 1 8 5.5Zm0-2.25a.875.875 0 1 0 0 1.75.875.875 0 0 0 0-1.75Z"
                    clipRule="evenodd"
                  />
                </svg>
                <span className="text-xs underline underline-offset-2 decoration-dotted">
                  How statuses work
                </span>
              </PopoverTrigger>
              <PopoverContent className="w-80 p-4" align="start">
                <h3 className="text-sm font-semibold text-foreground mb-3">
                  How statuses work
                </h3>
                <div className="space-y-2 mb-4">
                  {[
                    { token: "pink", name: "Assigned", desc: "Editor is working" },
                    { token: "yellow", name: "Review", desc: "Producer reviews or editor revises" },
                    { token: "pink", name: "Ready To Publish", desc: "Content ready to go live" },
                    { token: "green", name: "Scheduled / Published", desc: "Update status in Content page before it goes live" },
                  ].map(({ token, name, desc }) => (
                    <div key={name} className="flex items-start gap-3">
                      <span
                        className={cn(
                          "inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border shrink-0 mt-0.5",
                          statusClassFromToken(token)
                        )}
                      >
                        {name}
                      </span>
                      <span className="text-xs text-muted-foreground leading-tight pt-0.5">
                        {desc}
                      </span>
                    </div>
                  ))}
                </div>
                <div>
                  <p className="text-xs font-medium text-foreground mb-1.5">
                    At each status change:
                  </p>
                  <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
                    <li>Update assignee to whoever owns the next step</li>
                    <li>Tag them in the comments when needed</li>
                  </ul>
                </div>
              </PopoverContent>
            </Popover>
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

      <div className="flex flex-wrap items-center gap-2">
        <SelectPill
          label="Editor"
          value={selectedEditor}
          options={editorOptions}
          onChange={(v) => {
            const mark = editorFilterMark(v, selectedEditor, currentUserId);
            if (mark) trackUsage(mark, brand);
            filters.set("editor", v);
          }}
        />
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
        <SelectPill
          label="Source"
          value={selectedSource}
          options={SOURCES}
          onChange={(v) => filters.set("source", v)}
        />
        <SelectPill
          label="Sort"
          value={sortValue}
          options={SORT_OPTIONS}
          onChange={(v) => filters.set("sort", v)}
        />
        <div className="ml-auto">
          <ProductionListKeys
            brand={brand}
            ready={!loading}
            focusedId={focusedId}
            onFocus={setFocusedId}
            peekId={peekId}
            onPeek={setPeekId}
          />
        </div>
      </div>

      {peekId && (
        <ProductionPeek
          id={peekId}
          brand={brand}
          onClose={() => setPeekId(null)}
          onMoved={(id, status) => {
            // Published / Killed posts leave the list; approved or held ones
            // regroup. Either way the peek steps to the next post.
            const next = rowAfter(id);
            const leaves = status === "Published" || status === "Killed";
            setItems((prev) =>
              leaves ? prev.filter((i) => i.id !== id) : prev.map((i) => (i.id === id ? { ...i, status } : i)),
            );
            setPeekId(next);
          }}
        />
      )}

      {loading ? (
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
            <span className="text-sm">Loading production pipeline…</span>
          </div>
        </div>
      ) : (
        <div className="space-y-8">
          {pipelineStatuses.map((status) => {
            const statusItems = byStatus.get(status.name) ?? [];
            if (statusItems.length === 0) return null;
            const isFolded = showFolded(
              folded,
              status.name,
              statusItems.map((i) => i.id),
              nextIds,
            );
            return (
              // Keyed by name, not id: the fallback statuses render first and
              // the brand's own (same names, real ids) replace them, which
              // remounted every row mid-use (keyboard cursor, Next rows).
              <section key={status.name} className="space-y-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleFold(status.name)}
                    aria-expanded={!isFolded}
                    data-testid="fold-group"
                    data-status={status.name}
                    title={isFolded ? `Show ${status.name}` : `Fold ${status.name} — stays folded on this browser`}
                    className="group/fold inline-flex items-center gap-1.5 rounded -ml-1 pl-1 pr-1 py-0.5 hover:bg-muted/60 transition-colors"
                  >
                    <ChevronRightIcon
                      className={cn(
                        "h-3.5 w-3.5 text-muted-foreground/60 group-hover/fold:text-muted-foreground transition-transform",
                        !isFolded && "rotate-90",
                      )}
                      aria-hidden
                    />
                    <span
                      className={cn(
                        "inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border",
                        statusClassFromToken(status.color)
                      )}
                    >
                      {status.name}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {statusItems.length}
                    </span>
                  </button>
                  {!isFolded && (
                    <WaitingToggle
                      count={statusItems.filter((i) => waitingIds.has(i.id)).length}
                      active={waitingOnly}
                      onToggle={toggleWaiting}
                    />
                  )}
                </div>
                {!isFolded && (
                <ProductionPipelineTable
                  items={statusItems}
                  brand={brand}
                  sortKey={sortKey}
                  sortDir={sortDir}
                  onSort={toggleSort}
                  nextIds={nextIds}
                  group={status.name}
                  onPeek={setPeekId}
                  peekId={peekId}
                  focusedId={focusedId}
                  viewerId={currentUserId}
                />
                )}
              </section>
            );
          })}

          {pipelineItems.length === 0 && (
            <div className="text-center py-20">
              <p className="text-muted-foreground text-sm">
                {query ||
                selectedPlatform !== "all" ||
                selectedFormat !== "all" ||
                selectedSource !== "all" ||
                selectedEditor !== "all" ||
                waitingOnly
                  ? "No items match the current filters."
                  : "No items in the pipeline."}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
