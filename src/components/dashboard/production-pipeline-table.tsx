"use client";

import { useMemo } from "react";
import { ArrowUpRightIcon, EyeIcon, MessageSquareIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { AccountBadge } from "@/components/ui/account-badge";
import { SourceBadge } from "@/components/ui/source-badge";
import type { ProductionItem } from "@/types";
import { postTypeDisplay } from "@/lib/platforms";
import { trackUsage } from "@/lib/usage/track";
import { rememberRun } from "@/lib/production/run";
import { waitingInStatus } from "@/lib/production/waiting";
import { newCommentsFor } from "@/lib/production/new-comments";
import { peekCanApprove } from "@/lib/production/peek";
import { NewPill, markHintUsed } from "@/components/whats-new/new-pill";
import { HINT_CARDS } from "@/lib/whats-new/hint-ids";
import { useCanEditBrand } from "@/components/brand-access";

export type SortKey =
  | "editor"
  | "channel"
  | "content"
  | "format"
  | "views"
  | "created";
export type SortDir = "asc" | "desc";

interface ProductionPipelineTableProps {
  items: ProductionItem[];
  brand: string;
  /** Global sort lifted from ProductionView so a single "Sort" pill +
   *  any column header click drives every status table at once. Null
   *  key means "preserve API-returned order". */
  sortKey: SortKey | null;
  sortDir: SortDir;
  onSort: (key: SortKey) => void;
  /** Posts the content page's next card just offered (lib/my-work/next-rows):
   *  marked "Next" so the curator, back on the list after a Publish, sees
   *  which rows are the same post's remaining platforms. */
  nextIds?: ReadonlySet<string>;
  /** This table's status group ("Review"): opening a row remembers the group
   *  in on-screen order so the content page can step through it
   *  (lib/production/run). */
  group?: string;
  /** Open the row peek (production-run M4); the peeked row is tinted. */
  onPeek?: (id: string) => void;
  peekId?: string | null;
  /** The keyboard cursor's row (ProductionListKeys). */
  focusedId?: string | null;
  /** Who is looking: their own comments never count as new
   *  (lib/production/new-comments). */
  viewerId?: string | null;
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const diff = Date.now() - t;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function formatCompact(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}K`;
  return n.toLocaleString();
}

const CONFIDENCE_DOT: Record<string, string> = {
  high: "bg-emerald-500",
  med: "bg-amber-500",
  low: "bg-muted-foreground/40",
};

function personDisplay(
  displayName: string | null,
  email: string | null
): { name: string; initials: string; seed: string } {
  const source = displayName?.trim() || email?.split("@")[0] || "";
  if (!source) return { name: "—", initials: "?", seed: "" };
  const words = source
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1).toLowerCase());
  const name = displayName?.trim() || words.join(" ");
  const initials =
    words
      .map((w) => w[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "?";
  return { name, initials, seed: email || displayName || "" };
}

const AVATAR_COLORS = [
  "bg-rose-200 text-rose-800",
  "bg-amber-200 text-amber-800",
  "bg-emerald-200 text-emerald-800",
  "bg-sky-200 text-sky-800",
  "bg-violet-200 text-violet-800",
  "bg-pink-200 text-pink-800",
  "bg-teal-200 text-teal-800",
];

function avatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function PersonAvatar({
  avatarUrl,
  initials,
  colorClass,
  name,
}: {
  avatarUrl: string | null | undefined;
  initials: string;
  colorClass: string;
  name: string;
}) {
  if (avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={avatarUrl}
        alt={name}
        title={name}
        className="w-6 h-6 rounded-full object-cover shrink-0 bg-accent"
        referrerPolicy="no-referrer"
      />
    );
  }
  return (
    <span
      className={cn(
        "w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-semibold shrink-0",
        colorClass
      )}
      title={name}
    >
      {initials}
    </span>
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

export function ProductionPipelineTable({
  items,
  brand,
  sortKey,
  sortDir,
  onSort,
  nextIds,
  group,
  onPeek,
  peekId,
  focusedId,
  viewerId,
}: ProductionPipelineTableProps) {
  const canEdit = useCanEditBrand(brand);
  const sortedItems = useMemo(() => {
    if (!sortKey) return items;
    const dir = sortDir === "asc" ? 1 : -1;
    const keyFn = (item: ProductionItem): string | number | null => {
      switch (sortKey) {
        case "editor":
          return (
            item.editorName?.toLowerCase() ??
            item.editorEmail?.toLowerCase() ??
            null
          );
        case "channel":
          return item.account
            ? `${item.account.platform}:${item.account.handle.toLowerCase()}`
            : null;
        case "content":
          return item.title?.toLowerCase() ?? null;
        case "format":
          return item.format?.toLowerCase() ?? null;
        case "views":
          return item.prediction?.prediction ?? null;
        case "created":
          return item.createdAt ? new Date(item.createdAt).getTime() : null;
      }
    };
    return [...items].sort((a, b) => {
      const av = keyFn(a);
      const bv = keyFn(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") {
        return (av - bv) * dir;
      }
      return String(av).localeCompare(String(bv)) * dir;
    });
  }, [items, sortKey, sortDir]);

  if (items.length === 0) {
    return (
      <div className="px-4 py-6 text-center text-muted-foreground text-xs border border-border rounded-lg bg-card">
        No items.
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card overflow-hidden">
      <div className="overflow-x-auto">
        {/* min-w floors the table so the only flexible column (Content) can't
            collapse to 0 when the fixed columns (160+240+220+100+90 = 810px)
            exceed the viewport — without it, Content shrank to width:0 at narrow
            widths and its contents spilled over the Format column. The wrapper's
            overflow-x-auto scrolls horizontally instead. */}
        <table className="w-full min-w-[1024px] text-xs table-fixed">
          <colgroup>
            <col className="w-[160px]" />
            <col className="w-[240px]" />
            <col />
            <col className="w-[220px]" />
            <col className="w-[100px]" />
            <col className="w-[90px]" />
          </colgroup>
          <thead>
            <tr className="border-b border-border bg-accent/50">
              <SortableHeader
                label="Editor"
                sortKey="editor"
                activeKey={sortKey}
                direction={sortDir}
                onSort={onSort}
                className="whitespace-nowrap"
              />
              <SortableHeader
                label="Channel"
                sortKey="channel"
                activeKey={sortKey}
                direction={sortDir}
                onSort={onSort}
              />
              <SortableHeader
                label="Content"
                sortKey="content"
                activeKey={sortKey}
                direction={sortDir}
                onSort={onSort}
              />
              <SortableHeader
                label="Format"
                sortKey="format"
                activeKey={sortKey}
                direction={sortDir}
                onSort={onSort}
              />
              <SortableHeader
                label="Est. Views"
                sortKey="views"
                activeKey={sortKey}
                direction={sortDir}
                onSort={onSort}
                align="right"
                className="whitespace-nowrap"
                title="Predicted views — based on past performance of similar content"
              />
              <SortableHeader
                label="Created"
                sortKey="created"
                activeKey={sortKey}
                direction={sortDir}
                onSort={onSort}
                align="right"
                className="whitespace-nowrap"
                title="When the production_item row was created"
              />
            </tr>
          </thead>
          <tbody>
            {sortedItems.map((item) => {
              const editor = personDisplay(item.editorName, item.editorEmail);
              const editorColor = avatarColor(editor.seed || item.id);
              const isNext = nextIds?.has(item.id) ?? false;
              const nextLabel = postTypeDisplay(item.postType).label;
              return (
                <tr
                  key={item.id}
                  data-production-row={item.id}
                  data-focused={focusedId === item.id ? "" : undefined}
                  data-testid={isNext ? "production-next-row" : undefined}
                  className={cn(
                    "group/row border-b border-border/50 hover:bg-accent/30 transition-colors scroll-mt-24",
                    isNext && "bg-primary/5 shadow-[inset_3px_0_0_var(--color-primary)]",
                    // Keyboard cursor (ProductionListKeys) and the peeked row.
                    "data-[focused]:bg-accent/60 data-[focused]:shadow-[inset_3px_0_0_var(--color-foreground)]",
                    peekId === item.id && "bg-accent/60",
                  )}
                >
                  <td className="px-3 py-2">
                    {item.editorName || item.editorEmail ? (
                      <div className="flex items-center gap-2 min-w-0">
                        <PersonAvatar
                          avatarUrl={item.editorAvatarUrl}
                          initials={editor.initials}
                          colorClass={editorColor}
                          name={editor.name}
                        />
                        <span
                          className="text-sm text-foreground truncate"
                          title={editor.name}
                        >
                          {editor.name}
                        </span>
                      </div>
                    ) : (
                      <span className="text-sm text-muted-foreground">—</span>
                    )}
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
                  <td className="px-3 py-2 w-[40%]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <SourceBadge sourceType={item.sourceType} />
                      {isNext && (
                        <span className="shrink-0 rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">
                          Next{nextLabel ? ` · ${nextLabel}` : ""}
                        </span>
                      )}
                      <Link
                        href={`/${brand}/content/${item.id}`}
                        data-row-open
                        onClick={() => {
                          if (isNext) trackUsage("production:next-row:open", brand);
                          if (group) {
                            rememberRun({
                              brand,
                              group,
                              rows: sortedItems.map((r) => ({ id: r.id, title: r.title || "(Untitled)" })),
                            });
                          }
                        }}
                        className="text-sm font-medium text-foreground hover:text-primary hover:underline transition-colors truncate min-w-0"
                        title={item.title || "(Untitled)"}
                      >
                        {item.title || "(Untitled)"}
                      </Link>
                      {(() => {
                        // Fresh feedback from someone else: a quiet count
                        // that opens the peek (it lists the latest comments).
                        const fresh = newCommentsFor(item.recentComments, viewerId);
                        if (!fresh) return null;
                        const body = (
                          <>
                            <MessageSquareIcon className="size-3" aria-hidden />
                            {fresh.count}
                          </>
                        );
                        const cls =
                          "shrink-0 inline-flex items-center gap-0.5 rounded px-0.5 text-[11px] tabular-nums text-sky-600 dark:text-sky-400";
                        return onPeek ? (
                          <button
                            type="button"
                            data-testid="new-comments"
                            onClick={() => {
                              trackUsage("production:new-comments", brand);
                              onPeek(item.id);
                            }}
                            title={fresh.title}
                            aria-label={fresh.title}
                            className={cn(cls, "hover:bg-accent")}
                          >
                            {body}
                          </button>
                        ) : (
                          <span data-testid="new-comments" title={fresh.title} className={cls}>
                            {body}
                          </span>
                        );
                      })()}
                      {item.deliveryLink && (
                        // Review rows: the editor's handed-back link (the
                        // upload in YouTube Studio, the Canva design), so the
                        // reviewer opens the work without opening the post.
                        <a
                          href={item.deliveryLink.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="delivery-link"
                          onClick={() => trackUsage("production:delivery-link", brand)}
                          title={`${item.deliveryLink.by ? `${item.deliveryLink.by}'s` : "The"} link from the comments, ${formatRelativeTime(item.deliveryLink.at)}`}
                          className="shrink-0 inline-flex items-center gap-0.5 rounded px-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <ArrowUpRightIcon className="size-3" aria-hidden />
                          {item.deliveryLink.label}
                        </a>
                      )}
                      {item.publishedLink && (
                        <a
                          href={item.publishedLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-muted-foreground hover:text-foreground shrink-0"
                          title="Open published post"
                          aria-label="Open published post"
                        >
                          ↗
                        </a>
                      )}
                      {onPeek && peekCanApprove(item.status, canEdit) ? (
                        // Review rows: the peek approves or publishes without
                        // opening the post, but behind a hover-only eye it was
                        // opened twice in a month. A quiet always-visible
                        // label is the way in for whoever clears Review.
                        <button
                          type="button"
                          data-testid="quick-review"
                          onClick={() => {
                            trackUsage("production:peek", brand);
                            trackUsage("production:peek:quick-review", brand);
                            markHintUsed(HINT_CARDS.quickReview);
                            onPeek(item.id);
                          }}
                          title="Approve or publish without opening the post (Space)"
                          className="ml-auto shrink-0 inline-flex items-center gap-1 rounded px-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <EyeIcon className="size-3" aria-hidden />
                          Quick review
                          <NewPill id={HINT_CARDS.quickReview} />
                        </button>
                      ) : onPeek && (
                        <button
                          type="button"
                          onClick={() => {
                            trackUsage("production:peek", brand);
                            onPeek(item.id);
                          }}
                          aria-label="Peek"
                          title="Peek without opening (Space)"
                          className="ml-auto shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 group-data-[focused]/row:opacity-100"
                        >
                          <EyeIcon className="size-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-sm text-muted-foreground max-w-[220px]">
                    <div className="truncate" title={item.format || ""}>
                      {item.format || "—"}
                    </div>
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
                  </td>
                  <td
                    className="px-3 py-2 text-sm text-right tabular-nums text-muted-foreground"
                    title={
                      item.createdAt
                        ? new Date(item.createdAt).toLocaleString()
                        : undefined
                    }
                  >
                    {formatRelativeTime(item.createdAt)}
                    {(() => {
                      // Stuck in a hand-off status: one quiet amber line,
                      // only on the rows that need someone (lib/production/waiting).
                      const waiting = waitingInStatus(item.status, item.statusSince);
                      if (!waiting) return null;
                      return (
                        <div
                          data-testid="waiting-in-status"
                          className="text-[11px] leading-tight text-amber-600 dark:text-amber-400"
                          title={waiting.title}
                        >
                          waiting {waiting.days}d
                        </div>
                      );
                    })()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
