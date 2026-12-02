"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { TriageDialog } from "./triage-dialog";
import { NewsletterItemEditor } from "./newsletter-item-editor";
import { NewsletterDraftBadge } from "./newsletter-draft-badge";
import { useFeatureFlags } from "@/components/clip-editor/use-feature-flags";
import { ClipTriageDialog } from "./clip-triage-dialog";
import { ideaNeighbours, type IdeaNeighbours } from "./idea-nav";
import { ClipDraftBadge } from "@/components/clip-editor/drafts";
import { BulkKillDialog } from "./bulk-kill-dialog";
import { cn } from "@/lib/utils";
import { AccountBadge } from "@/components/ui/account-badge";
import { SourceBadge } from "@/components/ui/source-badge";
import type { ProductionItem } from "@/types";
import { oddsChip, oddsScore, oddsTone, oddsWhy } from "@/lib/clip-odds";
import { useEditableBrands } from "@/components/brand-access";
import { pillarWinLabel, type PillarWin } from "@/lib/pillar-wins/rule";
import { trackUsage } from "@/lib/usage/track";
import { MomentPreview } from "./moment-preview";

const VIEW_ONLY_TITLE = "View only — you don't have edit access to this brand";

interface ClipIdeaSummary {
  id: string;
  hook: string;
  angle: string;
  rationale: string;
  startSec: number;
  endSec: number;
  estimatedViews: number | null;
  status?: string;
  descriptAttempts?: number;
  acceptedEditorName?: string | null;
  acceptedProductionItemId?: string | null;
}

type SortKey = "channel" | "content" | "pillar" | "pillarDate" | "format" | "views";
type SortDir = "asc" | "desc";

interface AssignableUser {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

interface IdeaQueueTableProps {
  items: ProductionItem[];
  brand: string;
  emptyMessage: string;
  onMutate: () => void;
  /** Format-name → format-id map. When the current row's format name
   *  matches a key, the Format cell renders as a link to the format
   *  detail page. Missing key → plain text. */
  formatNameToId?: Record<string, string>;
  /** Long videos whose clips win (lib/pillar-wins), keyed by pillar id —
   *  the "clips N× usual" chip. Loaded by QueueView. */
  pillarWins?: Record<string, PillarWin>;
}

const NO_WINS: Record<string, PillarWin> = {};

function formatCompact(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}K`;
  return n.toLocaleString("en-US"); // in the server HTML: never the browser's locale
}

const CONFIDENCE_DOT: Record<string, string> = {
  high: "bg-emerald-500",
  med: "bg-amber-500",
  low: "bg-muted-foreground/40",
};

export function IdeaQueueTable({
  items,
  brand,
  emptyMessage,
  onMutate,
  formatNameToId,
  pillarWins = NO_WINS,
}: IdeaQueueTableProps) {
  const editable = useEditableBrands();
  const [users, setUsers] = useState<AssignableUser[]>([]);
  const [sortKey, setSortKey] = useState<SortKey | null>("pillarDate");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkKillOpen, setBulkKillOpen] = useState(false);
  const [bulkKilling, setBulkKilling] = useState(false);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "views" ? "desc" : "asc");
    }
  };

  // Rows skipped from the moment preview (watch-the-moment M2) leave the
  // table at once, without a refetch: a refetch swaps the table for a loading
  // panel, which would close the next idea's preview. Undo brings them back.
  const [skippedIds, setSkippedIds] = useState<ReadonlySet<string>>(() => new Set());
  const setSkipped = (id: string, skipped: boolean) =>
    setSkippedIds((prev) => {
      const next = new Set(prev);
      if (skipped) next.add(id);
      else next.delete(id);
      return next;
    });
  const shownItems = useMemo(
    () => (skippedIds.size === 0 ? items : items.filter((i) => !skippedIds.has(i.id))),
    [items, skippedIds],
  );

  const sortedItems = useMemo(() => {
    if (!sortKey) return shownItems;
    const dir = sortDir === "asc" ? 1 : -1;
    const keyFn = (item: ProductionItem): string | number | null => {
      switch (sortKey) {
        case "channel":
          return item.account
            ? `${item.account.platform}:${item.account.handle.toLowerCase()}`
            : null;
        case "content":
          return item.title?.toLowerCase() ?? null;
        case "pillar":
          return item.pillarContentTitle?.toLowerCase() ?? null;
        case "pillarDate":
          return item.pillarPublishedDate ?? null;
        case "format":
          return item.format?.toLowerCase() ?? null;
        case "views":
          return item.prediction?.prediction ?? null;
      }
    };
    const primary = (a: ProductionItem, b: ProductionItem): number => {
      const av = keyFn(a);
      const bv = keyFn(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") {
        return (av - bv) * dir;
      }
      return String(av).localeCompare(String(bv)) * dir;
    };
    return [...shownItems].sort((a, b) => {
      const p = primary(a, b);
      if (p !== 0 || sortKey !== "pillarDate") return p;
      // Within one video (the default sort), keep its clips together and put
      // the formats that beat this account's usual most often first
      // (lib/clip-odds.ts) — not the writer's view guess.
      const pa = a.pillarContentItemId ?? "";
      const pb = b.pillarContentItemId ?? "";
      if (pa !== pb) return pa < pb ? -1 : 1;
      if (!a.sourceClipIdeaId || !b.sourceClipIdeaId) return 0;
      return oddsScore(b.clipOdds) - oddsScore(a.clipOdds);
    });
  }, [shownItems, sortKey, sortDir]);

  // First-paint cap: the All tab holds ~400 rows; painting them all blew
  // the 1s content-visible budget. Sort/filter operate on the full set.
  const RENDER_CAP = 150;
  const [showAllRows, setShowAllRows] = useState(false);
  const visibleQueueRows = showAllRows ? sortedItems : sortedItems.slice(0, RENDER_CAP);

  // Previous / Next in the clip editor walks the clip rows in table order.
  // `navOpenId` is the idea the editor moved to (its row opens itself).
  const clipIdeaIds = useMemo(
    () => sortedItems.filter((i) => i.sourceClipIdeaId && i.postType !== "newsletter").map((i) => i.sourceClipIdeaId!),
    [sortedItems],
  );
  const [navOpenId, setNavOpenId] = useState<string | null>(null);
  // Long videos whose published clips beat the brand's usual clip
  // (lib/pillar-wins, loaded by QueueView) — a quiet chip beside their ideas.
  const pillarWinShown = useMemo(
    () => visibleQueueRows.some((i) => i.pillarContentItemId && pillarWins[i.pillarContentItemId]),
    [visibleQueueRows, pillarWins],
  );
  useEffect(() => {
    if (pillarWinShown) trackUsage("queue:pillar-wins:shown", brand);
  }, [pillarWinShown, brand]);
  const goToIdea = (ideaId: string) => {
    if (!visibleQueueRows.some((i) => i.sourceClipIdeaId === ideaId)) setShowAllRows(true);
    setNavOpenId(ideaId);
  };
  // The one clip idea whose "watch the moment" preview is open. Lives here,
  // not in the row, so ↓/↑ in the preview can hand over to the next row.
  const [momentId, setMomentId] = useState<string | null>(null);
  const goToMoment = (ideaId: string) => {
    if (!visibleQueueRows.some((i) => i.sourceClipIdeaId === ideaId)) setShowAllRows(true);
    setMomentId(ideaId);
  };

  // Prune selection to ids that are still in the visible list — keeps selection
  // sane when the user changes filters or items refresh.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(items.map((i) => i.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visible.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [items]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/users/assignable");
        if (!res.ok) return;
        const json = await res.json();
        if (!cancelled) setUsers(json.users || []);
      } catch {
        // Non-fatal — the picker just won't suggest anyone.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const allVisibleSelected =
    items.length > 0 && items.every((i) => selected.has(i.id));
  const someVisibleSelected = !allVisibleSelected && selected.size > 0;

  function toggleOne(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleAllVisible(checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) {
        for (const i of items) next.add(i.id);
      } else {
        for (const i of items) next.delete(i.id);
      }
      return next;
    });
  }

  function clearSelection() {
    setSelected(new Set());
  }

  // Bulk kill only when every selected row is on a brand the user can edit
  // (rows mix brands on /all).
  const canKillSelected =
    editable === "all" ||
    items.every((i) => !selected.has(i.id) || editable.includes(i.brand));

  async function bulkKill(reason: string) {
    const ids = Array.from(selected);
    if (ids.length === 0 || !canKillSelected) return;
    setBulkKilling(true);
    try {
      const results = await Promise.allSettled(
        ids.map((id) =>
          fetch("/api/production-items", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id,
              status: "Killed",
              killReason: reason,
            }),
          }).then(async (res) => {
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              throw new Error(err.error || `HTTP ${res.status}`);
            }
          })
        )
      );
      const ok = results.filter((r) => r.status === "fulfilled").length;
      const failed = results.length - ok;
      if (failed === 0) {
        toast.success(
          `Killed ${ok} idea${ok === 1 ? "" : "s"}`,
          { duration: 4000 }
        );
      } else if (ok === 0) {
        toast.error(`Failed to kill ${failed} idea${failed === 1 ? "" : "s"}`);
      } else {
        toast.warning(
          `Killed ${ok}, but ${failed} failed`,
          { duration: 6000 }
        );
      }
      setBulkKillOpen(false);
      clearSelection();
      onMutate();
    } finally {
      setBulkKilling(false);
    }
  }

  if (items.length === 0) {
    return (
      <div className="px-4 py-12 text-center text-muted-foreground text-sm border border-border rounded-lg bg-card">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {selected.size > 0 && (
        <div className="sticky top-2 z-10 flex justify-end pointer-events-none">
          <div className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-border bg-card/95 backdrop-blur pl-3 pr-1 py-1 shadow-md">
            <span className="text-xs text-foreground">
              <span className="font-semibold tabular-nums">{selected.size}</span>
              <span className="text-muted-foreground"> selected</span>
            </span>
            <button
              type="button"
              onClick={clearSelection}
              className="text-xs text-muted-foreground hover:text-foreground px-1"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setBulkKillOpen(true)}
              disabled={bulkKilling || !canKillSelected}
              title={canKillSelected ? undefined : VIEW_ONLY_TITLE}
              className="inline-flex items-center rounded-full bg-red-600 px-3 h-7 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
            >
              Kill {selected.size}
            </button>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs table-fixed min-w-[1216px]">
            <colgroup>
              <col className="w-[36px]" />
              <col className="w-[176px]" />
              <col className="w-[284px]" />
              <col className="w-[200px]" />
              {/* Wide enough for "Pillar Publish Date ↓" on one line (it overflowed into Format at 104px). */}
              <col className="w-[160px]" />
              <col className="w-[184px]" />
              <col className="w-[88px]" />
              <col className="w-[88px]" />
            </colgroup>
            <thead>
              <tr className="border-b border-border bg-accent/50">
                <th className="px-3 py-2.5">
                  <CheckboxCell
                    checked={allVisibleSelected}
                    indeterminate={someVisibleSelected}
                    onChange={(checked) => toggleAllVisible(checked)}
                    ariaLabel={
                      allVisibleSelected
                        ? "Deselect all"
                        : "Select all visible ideas"
                    }
                  />
                </th>
                <SortableHeader
                  label="Channel"
                  sortKey="channel"
                  activeKey={sortKey}
                  direction={sortDir}
                  onSort={toggleSort}
                  className="whitespace-nowrap"
                />
                <SortableHeader
                  label="Content"
                  sortKey="content"
                  activeKey={sortKey}
                  direction={sortDir}
                  onSort={toggleSort}
                />
                <SortableHeader
                  label="Pillar"
                  sortKey="pillar"
                  activeKey={sortKey}
                  direction={sortDir}
                  onSort={toggleSort}
                />
                <SortableHeader
                  label="Pillar Publish Date"
                  sortKey="pillarDate"
                  activeKey={sortKey}
                  direction={sortDir}
                  onSort={toggleSort}
                  className="whitespace-nowrap"
                  title="Publish date of the source pillar video"
                />
                <SortableHeader
                  label="Format"
                  sortKey="format"
                  activeKey={sortKey}
                  direction={sortDir}
                  onSort={toggleSort}
                />
                <th
                  scope="col"
                  className="px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap"
                  title="Clip-idea algorithm version that produced this row"
                >
                  Algorithm
                </th>
                <SortableHeader
                  label="Est. Views"
                  sortKey="views"
                  activeKey={sortKey}
                  direction={sortDir}
                  onSort={toggleSort}
                  align="right"
                  className="whitespace-nowrap"
                  title="Predicted views — based on past performance of similar content"
                />
              </tr>
            </thead>
            <tbody>
              {visibleQueueRows.map((item) => (
                <IdeaQueueRow
                  key={item.id}
                  item={item}
                  brand={brand}
                  users={users}
                  onDone={onMutate}
                  isSelected={selected.has(item.id)}
                  onToggleSelected={(checked) => toggleOne(item.id, checked)}
                  nav={item.sourceClipIdeaId ? ideaNeighbours(clipIdeaIds, item.sourceClipIdeaId) : null}
                  navOpen={!!navOpenId && navOpenId === item.sourceClipIdeaId}
                  onGoToIdea={goToIdea}
                  onNavClosed={() => setNavOpenId(null)}
                  momentOpen={!!momentId && momentId === item.sourceClipIdeaId}
                  // A row closing only clears it if it is still the open one: the row
                  // just handed over to (↓/↑, Skip) must not be closed by the old one.
                  onMomentOpenChange={(o) => {
                    const id = item.sourceClipIdeaId ?? null;
                    setMomentId((cur) => (o ? id : cur === id ? null : cur));
                  }}
                  onGoToMoment={goToMoment}
                  onMomentSkipped={(skipped) => setSkipped(item.id, skipped)}
                  pillarWin={item.pillarContentItemId ? (pillarWins[item.pillarContentItemId] ?? null) : null}
                  formatId={
                    item.format
                      ? (formatNameToId?.[item.format] ?? null)
                      : null
                  }
                />
              ))}
              {sortedItems.length > visibleQueueRows.length && (
                <tr>
                  <td colSpan={99} className="px-4 py-3 text-center">
                    <button type="button" onClick={() => setShowAllRows(true)} className="text-sm text-primary hover:underline">
                      Show all {sortedItems.length.toLocaleString("en-US")} rows
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <BulkKillDialog
        open={bulkKillOpen}
        onOpenChange={(o) => {
          if (!bulkKilling) setBulkKillOpen(o);
        }}
        count={selected.size}
        saving={bulkKilling}
        onConfirm={bulkKill}
      />
    </div>
  );
}

export function CheckboxCell({
  checked,
  indeterminate = false,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <label
      className="group/checkbox flex items-center justify-center cursor-pointer"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="relative grid size-4 grid-cols-1">
        <input
          type="checkbox"
          aria-label={ariaLabel}
          checked={checked}
          ref={(el) => {
            if (el) el.indeterminate = indeterminate;
          }}
          onChange={(e) => onChange(e.target.checked)}
          className={cn(
            "col-start-1 row-start-1 size-4 appearance-none rounded-[5px] border bg-white cursor-pointer transition-colors",
            "border-input hover:border-[#ff7a59]",
            "checked:border-[#ff5c35] checked:bg-[#ff5c35]",
            "indeterminate:border-[#ff5c35] indeterminate:bg-[#ff5c35]",
            "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff5c35]"
          )}
        />
        {/* Checkmark — visible only when checked */}
        <svg
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden
          className={cn(
            "pointer-events-none col-start-1 row-start-1 size-3.5 self-center justify-self-center stroke-white",
            checked && !indeterminate ? "opacity-100" : "opacity-0"
          )}
        >
          <path
            d="M3 8L6 11L11 3.5"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {/* Indeterminate dash — visible only when indeterminate */}
        <svg
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden
          className={cn(
            "pointer-events-none col-start-1 row-start-1 size-3.5 self-center justify-self-center stroke-white",
            indeterminate ? "opacity-100" : "opacity-0"
          )}
        >
          <path
            d="M3 7H11"
            strokeWidth={2}
            strokeLinecap="round"
          />
        </svg>
      </div>
    </label>
  );
}

function SortableHeader({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
  align = "left",
  className,
  title,
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey | null;
  direction: SortDir;
  onSort: (key: SortKey) => void;
  align?: "left" | "right";
  className?: string;
  title?: string;
}) {
  const active = activeKey === sortKey;
  const arrow = !active ? "" : direction === "asc" ? "↑" : "↓";
  return (
    <th
      className={cn(
        "px-3 py-2.5 font-mono uppercase tracking-wider text-[10px] text-muted-foreground",
        align === "right" ? "text-right" : "text-left",
        className
      )}
      title={title}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          "inline-flex items-center gap-1 hover:text-foreground transition-colors cursor-pointer",
          align === "right" && "justify-end",
          active && "text-foreground"
        )}
      >
        <span>{label}</span>
        <span
          className={cn(
            "inline-block w-2 text-[10px]",
            !active && "opacity-0"
          )}
          aria-hidden
        >
          {arrow}
        </span>
      </button>
    </th>
  );
}

function IdeaQueueRow({
  item,
  brand,
  users,
  onDone,
  isSelected,
  onToggleSelected,
  formatId,
  nav,
  navOpen,
  onGoToIdea,
  onNavClosed,
  momentOpen,
  onMomentOpenChange,
  onGoToMoment,
  onMomentSkipped,
  pillarWin,
}: {
  item: ProductionItem;
  brand: string;
  users: AssignableUser[];
  onDone: () => void;
  isSelected: boolean;
  onToggleSelected: (checked: boolean) => void;
  formatId: string | null;
  nav: IdeaNeighbours | null;
  /** Opened by Previous / Next from a neighbour's editor, not a click. */
  navOpen: boolean;
  onGoToIdea: (ideaId: string) => void;
  onNavClosed: () => void;
  momentOpen: boolean;
  onMomentOpenChange: (open: boolean) => void;
  onGoToMoment: (ideaId: string) => void;
  onMomentSkipped: (skipped: boolean) => void;
  pillarWin: PillarWin | null;
}) {
  const [clicked, setClicked] = useState(false);
  const open = clicked || navOpen;
  const setOpen = (next: boolean) => {
    setClicked(next);
    if (!next && navOpen) onNavClosed();
  };
  const isClip = !!item.sourceClipIdeaId;
  const flags = useFeatureFlags();
  // Newsletter ideas open the newsletter editor (flagged); others still triage them.
  const isNewsletter = item.postType === "newsletter" && !!flags?.newsletterDrafter;
  const [clipIdea, setClipIdea] = useState<ClipIdeaSummary | null>(null);
  const [clipIdeaError, setClipIdeaError] = useState<string | null>(null);

  // Lazy-fetch the clip_ideas row only when the user opens the modal — the
  // queue can hold hundreds of items so denormalizing the LLM rationale onto
  // every row would bloat the report payload. Re-fetches on every open so a
  // hook edit from the per-pillar panel is reflected. We avoid clearing
  // state synchronously to satisfy react-hooks/set-state-in-effect — stale
  // state is suppressed in render via an id match instead.
  useEffect(() => {
    if (!isClip || !open || !item.sourceClipIdeaId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/clip-ideas/${item.sourceClipIdeaId}`);
        if (!res.ok) {
          if (!cancelled) setClipIdeaError(`HTTP ${res.status}`);
          return;
        }
        const json = (await res.json()) as ClipIdeaSummary;
        if (!cancelled) {
          setClipIdea(json);
          setClipIdeaError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setClipIdeaError(err instanceof Error ? err.message : "Fetch failed");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isClip, open, item.sourceClipIdeaId]);

  // Suppress stale data from a previous row's fetch by id-matching.
  const visibleClipIdea =
    clipIdea && clipIdea.id === item.sourceClipIdeaId ? clipIdea : null;

  return (
    <tr
      className={cn(
        "border-b border-border/50 transition-colors",
        isSelected
          ? "bg-[#ff7a59]/10 hover:bg-[#ff7a59]/15"
          : "hover:bg-accent/30"
      )}
    >
      <td className="px-3 py-2 align-middle">
        <CheckboxCell
          checked={isSelected}
          onChange={onToggleSelected}
          ariaLabel={isSelected ? "Deselect idea" : "Select idea"}
        />
      </td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap gap-1 min-w-0">
          <AccountBadge
            account={item.account}
            postType={item.postType}
            variant="avatar"
          />
        </div>
      </td>
      <td className="px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <SourceBadge sourceType={item.sourceType} />
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="text-left text-sm font-medium text-foreground hover:text-primary hover:underline transition-colors truncate block min-w-0"
            title={item.title || "(Untitled)"}
          >
            {item.title || "(Untitled)"}
          </button>
          {isClip && item.sourceClipIdeaId && (
            <MomentPreview
              clipIdeaId={item.sourceClipIdeaId}
              hook={item.title || "(Untitled)"}
              brand={brand}
              itemBrand={item.brand}
              open={momentOpen}
              onOpenChange={onMomentOpenChange}
              nav={nav}
              onGo={onGoToMoment}
              onOpenEditor={() => setOpen(true)}
              onSkipped={onMomentSkipped}
            />
          )}
          {/* Renders nothing without the `clipEditor` feature flag. */}
          <ClipDraftBadge clipIdeaId={item.sourceClipIdeaId} />
          {/* A drafted newsletter edition (flag `newsletterDrafter`). */}
          <NewsletterDraftBadge itemId={item.id} postType={item.postType} />
        </div>
      </td>
      <td className="px-3 py-2 text-sm text-muted-foreground max-w-[220px]">
        {item.pillarContentItemId && item.pillarContentTitle ? (
          <Link
            href={`/${brand}/content/${item.pillarContentItemId}`}
            className="truncate block hover:text-primary hover:underline transition-colors"
            title={item.pillarContentTitle}
          >
            {item.pillarContentTitle}
          </Link>
        ) : (
          <span className="truncate block">—</span>
        )}
        {pillarWin && item.pillarContentItemId && <PillarWinChip win={pillarWin} href={`/${brand}/content/${item.pillarContentItemId}?tab=derivatives`} brand={brand} />}
      </td>
      <td className="px-3 py-2 text-xs text-muted-foreground tabular-nums whitespace-nowrap">
        {item.pillarPublishedDate ?? "—"}
      </td>
      <td className="px-3 py-2 text-sm text-muted-foreground max-w-[220px]">
        {item.format && formatId ? (
          <Link
            href={`/${brand}/formats/${formatId}`}
            className="truncate block hover:text-foreground hover:underline"
            title={`Open format "${item.format}"`}
            onClick={(e) => e.stopPropagation()}
          >
            {item.format}
          </Link>
        ) : (
          <div className="truncate" title={item.format || ""}>
            {item.format || "—"}
          </div>
        )}
        {item.clipOdds && <ClipOddsChip odds={item.clipOdds} />}
      </td>
      <td className="px-3 py-2 text-xs">
        {item.clipAlgorithmLabel ? (
          <span
            className="inline-flex items-center rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-mono uppercase tracking-wider text-[10px] text-muted-foreground"
            title="Clip-idea algorithm version"
          >
            {item.clipAlgorithmLabel}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-3 py-2 text-sm text-right tabular-nums">
        {item.prediction && item.prediction.prediction != null ? (
          <div
            className="inline-flex items-center gap-1.5 justify-end"
            title={`Range ${formatCompact(item.prediction.p25)}–${formatCompact(
              item.prediction.p75
            )} · ${item.prediction.confidence} confidence${
              item.prediction.cohortBreakdown.length
                ? ` · ${item.prediction.cohortBreakdown
                    .map(
                      (c) =>
                        `${c.label}: ${c.n} posts, median ${formatCompact(c.median)}`
                    )
                    .join(" · ")}`
                : ""
            }`}
          >
            <span
              className={cn(
                "w-1.5 h-1.5 rounded-full",
                CONFIDENCE_DOT[item.prediction.confidence] ??
                  CONFIDENCE_DOT.low
              )}
              aria-hidden
            />
            <span className="text-foreground">
              {formatCompact(item.prediction.prediction)}
            </span>
          </div>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
        {isNewsletter ? (
          <NewsletterItemEditor itemId={item.id} open={open} onOpenChange={setOpen} onDone={onDone} />
        ) : isClip ? (
          <ClipTriageDialog
            open={open}
            onOpenChange={setOpen}
            idea={visibleClipIdea}
            ideaId={item.sourceClipIdeaId}
            onDone={onDone}
            brand={brand}
            itemBrand={item.brand}
            nav={
              nav
                ? {
                    ...nav,
                    onGo: (ideaId) => {
                      setClicked(false);
                      onGoToIdea(ideaId);
                    },
                  }
                : undefined
            }
          />
        ) : (
          <TriageDialog
            open={open}
            onOpenChange={setOpen}
            item={item}
            brand={brand}
            users={users}
            onDone={onDone}
          />
        )}
        {isClip && open && !visibleClipIdea && clipIdeaError && (
          <span className="sr-only" role="alert">
            Failed to load clip idea: {clipIdeaError}
          </span>
        )}
      </td>
    </tr>
  );
}

/** "11/20 beat usual" under a clip row's format: how this format's recent
 *  clips did against the account's usual post. Quiet unless it's clearly
 *  above or below a coin flip. */
function ClipOddsChip({ odds }: { odds: NonNullable<ProductionItem["clipOdds"]> }) {
  const tone = oddsTone(odds);
  return (
    <div
      data-testid="clip-odds"
      className={cn(
        "mt-0.5 text-[11px] tabular-nums whitespace-nowrap",
        tone === "up" ? "text-emerald-700 dark:text-emerald-400" : tone === "down" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground",
      )}
      title={oddsWhy(odds)}
    >
      {oddsChip(odds)}
    </div>
  );
}

/** "clips 2.9× usual" under a long video whose clips beat the brand's usual. */
function PillarWinChip({ win, href, brand }: { win: PillarWin; href: string; brand: string }) {
  const { text, title } = pillarWinLabel(win);
  return (
    <Link
      href={href}
      data-testid="pillar-win"
      title={title}
      onClick={() => trackUsage("queue:pillar-wins:open", brand)}
      className="mt-0.5 inline-block rounded-full bg-emerald-500/10 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 whitespace-nowrap"
    >
      {text}
    </Link>
  );
}
