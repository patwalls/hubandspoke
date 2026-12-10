"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { AccountBadge } from "@/components/ui/account-badge";
import { CrossPostTriageDialog, type GateFailure } from "./cross-post-triage-dialog";
import { usualAllDone, type TargetCommonalityRow } from "@/lib/cross-post-usual";
import { trackUsage } from "@/lib/usage/track";
import type { ChannelReach } from "@/lib/channel-reach";
import type {
  BrandAccount,
  CrossPostCandidate,
} from "@/lib/services/cross-post-candidates";

type SortKey = "channel" | "content" | "pillar" | "format" | "views" | "ratio";
type SortDir = "asc" | "desc";

interface CrossPostQueueTableProps {
  items: CrossPostCandidate[];
  brandAccounts: BrandAccount[];
  brand: string;
  emptyMessage: string;
  targetCommonality?: Record<string, TargetCommonalityRow[]>;
  /** What each target typically gets (30 d), keyed `<accountId>:<postType>`. */
  channelReach?: Record<string, ChannelReach>;
  onMutate: () => void;
}

// Hot posts that already have a copy on every usual channel of their format
// fold behind one line at the bottom — the curator was dismissing them one by
// one because there was nothing left to post. The open/closed choice sticks
// per browser.
const SHOW_DONE_KEY = "cross-post-queue:show-done";

function formatCompact(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}K`;
  return n.toLocaleString();
}

function relativeAge(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 0) return "just now";
  const hrs = ms / 3_600_000;
  if (hrs < 1) return `${Math.round(ms / 60_000)}m`;
  if (hrs < 24) return `${Math.round(hrs)}h`;
  return `${Math.round(hrs / 24)}d`;
}

export function CrossPostQueueTable({
  items,
  brandAccounts,
  brand,
  emptyMessage,
  targetCommonality,
  channelReach,
  onMutate,
}: CrossPostQueueTableProps) {
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "views" || key === "ratio" ? "desc" : "asc");
    }
  };

  const sortedItems = useMemo(() => {
    if (!sortKey) return items;
    const dir = sortDir === "asc" ? 1 : -1;
    const keyFn = (item: CrossPostCandidate): string | number | null => {
      switch (sortKey) {
        case "channel":
          return `${item.account.platform}:${item.account.handle.toLowerCase()}`;
        case "content":
          return item.title?.toLowerCase() ?? null;
        case "pillar":
          return item.pillarContentTitle?.toLowerCase() ?? null;
        case "format":
          return item.format?.toLowerCase() ?? null;
        case "views":
          return item.views;
        case "ratio":
          // Sort auto-admitted "new format" rows (Infinity) above everything,
          // then fall through to numeric ratio order. NaN-safe.
          return Number.isFinite(item.hotnessRatio)
            ? item.hotnessRatio
            : Number.MAX_SAFE_INTEGER;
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

  // Split after sorting so both halves keep the chosen order.
  const [openItems, doneItems] = useMemo(() => {
    const open: CrossPostCandidate[] = [];
    const done: CrossPostCandidate[] = [];
    for (const item of sortedItems) {
      (usualAllDone(targetCommonality?.[item.format], item.existingCrossPosts) ? done : open).push(item);
    }
    return [open, done];
  }, [sortedItems, targetCommonality]);

  const [showDone, setShowDone] = useState(false);
  useEffect(() => {
    try {
      setShowDone(window.localStorage.getItem(SHOW_DONE_KEY) === "1");
    } catch {
      // storage blocked: stay folded
    }
  }, []);
  const toggleDone = () => {
    const next = !showDone;
    setShowDone(next);
    trackUsage(next ? "cross-post:usual-done:unfold" : "cross-post:usual-done:fold", brand);
    try {
      window.localStorage.setItem(SHOW_DONE_KEY, next ? "1" : "0");
    } catch {
      // storage blocked: the choice lasts this visit
    }
  };
  const shownMarked = useRef(false);
  useEffect(() => {
    if (shownMarked.current || doneItems.length === 0) return;
    shownMarked.current = true;
    trackUsage("cross-post:usual-done:shown", brand);
  }, [doneItems.length, brand]);

  const renderRow = (item: CrossPostCandidate) => (
    <CrossPostQueueRow
      key={item.id}
      item={item}
      brandAccounts={brandAccounts}
      brand={brand}
      targetCommonality={targetCommonality}
      channelReach={channelReach}
      onActioned={onMutate}
    />
  );

  if (items.length === 0) {
    return (
      <div className="px-4 py-12 text-center text-muted-foreground text-sm border border-border rounded-lg bg-card">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-xs table-fixed">
          <colgroup>
            <col className="w-[240px]" />
            <col />
            <col className="w-[200px]" />
            <col className="w-[200px]" />
            <col className="w-[90px]" />
            <col className="w-[120px]" />
            <col className="w-[60px]" />
          </colgroup>
          <thead>
            <tr className="border-b border-border bg-accent/50">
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
                label="Format"
                sortKey="format"
                activeKey={sortKey}
                direction={sortDir}
                onSort={toggleSort}
              />
              <SortableHeader
                label="Views"
                sortKey="views"
                activeKey={sortKey}
                direction={sortDir}
                onSort={toggleSort}
                align="right"
                className="whitespace-nowrap"
                title="Total views — fresh within ~1h via the performance-decay sync"
              />
              <SortableHeader
                label="Hotness"
                sortKey="ratio"
                activeKey={sortKey}
                direction={sortDir}
                onSort={toggleSort}
                align="right"
                className="whitespace-nowrap"
                title={
                  "Why this post is in the queue.\n\n" +
                  "We compute up to two flavors of ratio per post and take the strongest:\n" +
                  "  · Velocity — views captured at 15m / 30m / 1h / 2h / 4h / 8h / 24h / 48h\n" +
                  "    after publish, vs P60 of the format's same-checkpoint cohort over\n" +
                  "    the last 90 days.\n" +
                  "  · Lifetime — cumulative views vs the format's lifetime P60.\n\n" +
                  "The badge shows which signal won (e.g. \"5.2× 1h\" or \"1.8× lifetime\").\n" +
                  "1.0× = at the bar; ≥1.0× admits the post to the queue.\n\n" +
                  "Posts in formats with no cohort yet auto-surface as NEW."
                }
              />
              <th
                scope="col"
                className="px-3 py-2.5 text-right font-mono uppercase tracking-wider text-[10px] text-muted-foreground whitespace-nowrap"
              >
                Age
              </th>
            </tr>
          </thead>
          <tbody>
            {openItems.map(renderRow)}
            {openItems.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground text-sm">
                  Every hot post is already on its usual channels.
                </td>
              </tr>
            )}
            {doneItems.length > 0 && (
              <tr className="border-t border-border">
                <td colSpan={7} className="px-3 py-2">
                  <button
                    type="button"
                    onClick={toggleDone}
                    aria-expanded={showDone}
                    data-testid="cross-post-done-toggle"
                    className="text-[11px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    title="These hot posts already have a copy on every channel their format usually goes to."
                  >
                    {showDone ? "▾" : "▸"} {doneItems.length} already on their usual channels
                  </button>
                </td>
              </tr>
            )}
            {showDone && doneItems.map(renderRow)}
          </tbody>
        </table>
      </div>
    </div>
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
          className={cn("inline-block w-2 text-[10px]", !active && "opacity-0")}
          aria-hidden
        >
          {arrow}
        </span>
      </button>
    </th>
  );
}

function CrossPostQueueRow({
  item,
  brandAccounts,
  brand,
  targetCommonality,
  channelReach,
  onActioned,
}: {
  item: CrossPostCandidate;
  brandAccounts: BrandAccount[];
  brand: string;
  targetCommonality?: Record<string, TargetCommonalityRow[]>;
  channelReach?: Record<string, ChannelReach>;
  onActioned: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Instant submit (cross-post-instant M4): the row hides the moment
  // "Cross-post N" is clicked and stays mounted so a refusal can bring it
  // back with the dialog reopened on the "I'll do it manually" banner.
  const [pending, setPending] = useState(false);
  const [reopenFailures, setReopenFailures] = useState<GateFailure[] | null>(null);

  // Badge: stacked ratio + signal so the operator knows which checkpoint
  // triggered (early-velocity rocket vs late-bloomer lifetime hit). "NEW"
  // when the candidate auto-admitted in a cohort-less format.
  const top = item.topSignal;
  const isNewFormat = top == null;
  const ratioBadgeClass = isNewFormat
    ? "bg-violet-100 text-violet-900 border-violet-200"
    : top.ratio >= 3
    ? "bg-emerald-100 text-emerald-900 border-emerald-200"
    : top.ratio >= 1.5
    ? "bg-amber-100 text-amber-900 border-amber-200"
    : "bg-muted text-muted-foreground border-border";

  return (
    <tr
      className={`border-b border-border/50 hover:bg-accent/30 transition-colors${pending ? " hidden" : ""}`}
      data-pending={pending ? "true" : undefined}
    >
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
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="text-left text-sm font-medium text-foreground hover:text-primary hover:underline transition-colors truncate block min-w-0"
            title={item.title || "(Untitled)"}
          >
            {item.title || "(Untitled)"}
          </button>
          {item.existingCrossPosts.length > 0 && (
            <span
              className="text-[10px] text-muted-foreground whitespace-nowrap"
              title={`${item.existingCrossPosts.length} cross-post${
                item.existingCrossPosts.length === 1 ? "" : "s"
              } already created`}
            >
              · {item.existingCrossPosts.length} done
            </span>
          )}
        </div>
      </td>
      <td className="px-3 py-2 text-sm text-muted-foreground max-w-[200px]">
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
      </td>
      <td className="px-3 py-2 text-sm text-muted-foreground max-w-[200px]">
        <div className="truncate" title={item.format || ""}>
          {item.format || "—"}
        </div>
      </td>
      <td className="px-3 py-2 text-sm text-right tabular-nums text-foreground">
        {formatCompact(item.views)}
      </td>
      <td className="px-3 py-2 text-right">
        <span
          className={cn(
            "inline-flex flex-col items-end leading-tight rounded-md border px-2 py-1 whitespace-nowrap",
            ratioBadgeClass
          )}
          title={buildHotnessTooltip(item)}
        >
          {isNewFormat ? (
            <span className="font-semibold tracking-wider text-[11px]">
              NEW
            </span>
          ) : (
            <>
              <span className="font-semibold tabular-nums text-[12px]">
                {top.ratio.toFixed(1)}×
              </span>
              <span className="font-mono uppercase tracking-wider text-[9px] opacity-70">
                {top.kind}
              </span>
            </>
          )}
        </span>
      </td>
      <td className="px-3 py-2 text-xs text-right text-muted-foreground tabular-nums whitespace-nowrap">
        {relativeAge(item.publishedAt ?? item.publishedDate)}
        <CrossPostTriageDialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setReopenFailures(null);
          }}
          candidate={item}
          brandAccounts={brandAccounts}
          brand={brand}
          targetCommonality={targetCommonality}
          channelReach={channelReach}
          onActioned={onActioned}
          onSubmitStarted={() => setPending(true)}
          onSubmitFailed={(failures) => {
            setPending(false);
            if (failures.length > 0) {
              setReopenFailures(failures);
              setOpen(true);
            }
          }}
          initialGateFailures={reopenFailures ?? undefined}
        />
      </td>
    </tr>
  );
}

function buildHotnessTooltip(item: CrossPostCandidate): string {
  if (item.topSignal == null) {
    return [
      `No cohort to compare against — neither "${item.format}" nor`,
      `the broader ${item.postType} cohort has any prior posts.`,
      "Auto-surfacing for human review until data shows up.",
    ].join("\n");
  }
  const lines = [`Why this is hot:`, `  ${item.whyHot}`, "", `All signals:`];
  for (const s of item.hotnessSignals) {
    const pctLabel = `P${Math.round(s.percentile * 100)}`;
    const cohortHint = s.cohortKind === "postType" ? " ↩ fallback" : "";
    lines.push(
      `  · ${s.label}: ${s.ratio.toFixed(2)}× (${formatCompact(s.views)} vs ${formatCompact(s.bar)} ${pctLabel} of ${s.cohortLabel}, cohort ${s.cohortSize})${cohortHint}`
    );
  }
  lines.push("");
  lines.push("Velocity uses the 15m/30m/1h/2h/4h/8h/24h/48h snapshots");
  lines.push("captured after publish; lifetime uses cumulative views.");
  lines.push("If a format has no cohort, we fall back to comparing against");
  lines.push("every post of the same post type (marked ↩ fallback).");
  return lines.join("\n");
}
