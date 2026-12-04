"use client";

import { useLocalDate, type LocalDateFormatter } from "@/lib/hooks/use-local-date";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, Calendar, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { startVisibleInterval } from "@/lib/visible-interval";
import { postTypeLabel } from "@/lib/badge-colors";
import { useCanEditBrand } from "@/components/brand-access";
import { KillIdeaDialog } from "./kill-idea-dialog";
import { trackUsage } from "@/lib/usage/track";

const VIEW_ONLY_TITLE = "View only — you don't have edit access to this brand";
import type {
  ScheduledReviewData,
  ScheduledMatchSuggestionView,
  NeedsAttentionItemView,
  WatchingItemView,
} from "@/lib/services/schedule-reconcile/review";

const WHEN_FORMAT: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

function fmt(iso: string | null, formatDate: LocalDateFormatter): string {
  if (!iso) return "—";
  if (Number.isNaN(new Date(iso).getTime())) return "—";
  return formatDate(iso, WHEN_FORMAT);
}

function PostBox({
  heading,
  title,
  hook,
  postType,
  timeLabel,
  time,
  href,
  external,
}: {
  heading: string;
  title: string | null;
  hook: string | null;
  postType: string | null;
  timeLabel: string;
  time: string | null;
  href?: string | null;
  external?: boolean;
}) {
  const formatDate = useLocalDate();
  const body = (
    <>
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {heading}
      </div>
      <div className="mt-1 text-sm font-medium text-foreground line-clamp-2">
        {title || hook || "(untitled)"}
      </div>
      {hook && hook !== title ? (
        <div className="mt-0.5 text-xs text-muted-foreground line-clamp-2">
          {hook}
        </div>
      ) : null}
      <div className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="rounded bg-muted px-1.5 py-0.5">
          {postTypeLabel(postType)}
        </span>
        <span>
          {timeLabel}: {fmt(time, formatDate)}
        </span>
      </div>
    </>
  );
  const className =
    "flex-1 rounded-md border border-border bg-card p-3 transition-colors";
  if (href) {
    return external ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={`${className} hover:border-foreground/30`}
      >
        {body}
      </a>
    ) : (
      <Link href={href} className={`${className} hover:border-foreground/30`}>
        {body}
      </Link>
    );
  }
  return <div className={className}>{body}</div>;
}

function SuggestionCard({
  brand,
  s,
  onResolved,
}: {
  brand: string;
  s: ScheduledMatchSuggestionView;
  onResolved: (id: string) => void;
}) {
  const canEdit = useCanEditBrand(brand);
  const [busy, setBusy] = useState<"confirm" | "reject" | null>(null);

  async function act(action: "confirm" | "reject") {
    if (!canEdit) return;
    setBusy(action);
    try {
      const res = await fetch(`/api/scheduled-matches/${s.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Couldn't update match");
        return;
      }
      toast.success(action === "confirm" ? "Tied & published" : "Match rejected");
      onResolved(s.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
          {s.score}% match
        </span>
        {s.reason ? (
          <span className="text-xs text-muted-foreground line-clamp-1">
            {s.reason}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
        <PostBox
          heading="Scheduled (your plan)"
          title={s.scheduled.title}
          hook={s.scheduled.hook}
          postType={s.scheduled.postType}
          timeLabel={s.scheduled.expectedPublishAt ? "expected" : "scheduled"}
          time={s.scheduled.expectedPublishAt ?? s.scheduled.scheduledAt}
          href={`/${brand}/content/${s.scheduled.id}`}
        />
        <ArrowRight className="mx-auto size-4 shrink-0 rotate-90 text-muted-foreground sm:rotate-0" />
        <PostBox
          heading="Live post (detected)"
          title={s.candidate.title}
          hook={s.candidate.hook}
          postType={s.candidate.postType}
          timeLabel="published"
          time={s.candidate.publishedAt}
          href={s.candidate.publishedLink}
          external
        />
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy !== null || !canEdit}
          title={canEdit ? undefined : VIEW_ONLY_TITLE}
          onClick={() => act("reject")}
        >
          {busy === "reject" ? "Rejecting…" : "Not a match"}
        </Button>
        <Button
          size="sm"
          disabled={busy !== null || !canEdit}
          title={canEdit ? undefined : VIEW_ONLY_TITLE}
          onClick={() => act("confirm")}
        >
          {busy === "confirm" ? "Tying…" : "Confirm & publish"}
        </Button>
      </div>
    </div>
  );
}

function NeedsAttentionRow({
  brand,
  n,
  onPublished,
}: {
  brand: string;
  n: NeedsAttentionItemView;
  onPublished: (id: string) => void;
}) {
  const formatDate = useLocalDate();
  const canEdit = useCanEditBrand(brand);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [killOpen, setKillOpen] = useState(false);

  // The post never went out: send it back to Ready To Publish (post it after
  // all) or kill it. Same PUT the status menu uses, so the status_change
  // event and its side effects are identical. Either way it leaves
  // Scheduled, so it drops off this list and out of the header banner's count.
  async function move(status: "Ready To Publish" | "Killed", killReason?: string) {
    if (!canEdit || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/production-items", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: n.id, status, ...(killReason ? { killReason } : {}) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || `Couldn't move to ${status}`);
        return;
      }
      trackUsage(
        status === "Killed" ? "scheduled:attention:killed" : "scheduled:attention:back-to-ready",
        brand,
      );
      toast.success(`Moved to ${status}`);
      setKillOpen(false);
      onPublished(n.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    if (!canEdit) return;
    const url = link.trim();
    if (!url) {
      toast.error("Paste the live post link first");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/production-items/${n.id}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "publish", link: url }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Couldn't mark as published");
        return;
      }
      toast.success("Marked as published");
      onPublished(n.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-md border border-border bg-card px-3 py-2">
      <div className="flex items-center gap-3">
        <Calendar className="size-4 shrink-0 text-muted-foreground" />
        <Link
          href={`/${brand}/content/${n.id}`}
          className="min-w-0 flex-1 hover:underline"
        >
          <div className="truncate text-sm font-medium text-foreground">
            {n.title || "(untitled)"}
          </div>
          <div className="text-[11px] text-muted-foreground">
            {postTypeLabel(n.postType)} ·{" "}
            {n.expectedPublishAt
              ? `scheduled for ${fmt(n.expectedPublishAt, formatDate)}`
              : `scheduled on ${fmt(n.scheduledAt, formatDate)}, no publish date set`}
          </div>
        </Link>
        {open ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              setLink("");
            }}
          >
            Cancel
          </Button>
        ) : (
          <>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => void move("Ready To Publish")}
              disabled={!canEdit || busy}
              title={canEdit ? "It didn't go out — put it back in Ready To Publish" : VIEW_ONLY_TITLE}
            >
              Back to Ready
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => setKillOpen(true)}
              disabled={!canEdit || busy}
              title={canEdit ? "It didn't go out and won't — kill it" : VIEW_ONLY_TITLE}
            >
              Kill…
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setOpen(true)}
              disabled={!canEdit || busy}
              title={canEdit ? undefined : VIEW_ONLY_TITLE}
            >
              Mark published
            </Button>
          </>
        )}
      </div>
      {open ? (
        <div className="mt-2 flex items-center gap-2 pl-7">
          <input
            type="url"
            autoFocus
            value={link}
            disabled={busy}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void publish();
            }}
            placeholder="Paste the live post URL…"
            className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:border-foreground/40"
          />
          <Button
            size="sm"
            disabled={busy || link.trim().length === 0}
            onClick={() => void publish()}
          >
            {busy ? "Publishing…" : "Publish"}
          </Button>
        </div>
      ) : null}
      <KillIdeaDialog
        open={killOpen}
        onOpenChange={(o) => !busy && setKillOpen(o)}
        title={n.title ?? ""}
        noun="post"
        saving={busy}
        onConfirm={(reason) => move("Killed", reason)}
      />
    </div>
  );
}

export function ScheduledReview({
  brand,
  initialData,
}: {
  brand: string;
  initialData: ScheduledReviewData;
}) {
  const formatDate = useLocalDate();
  const [data, setData] = useState<ScheduledReviewData>(initialData);

  const refetch = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/scheduled-matches?brand=${encodeURIComponent(brand)}`,
      );
      if (res.ok) setData(await res.json());
    } catch {
      // best-effort refresh; the optimistic removal already updated the UI
    }
  }, [brand]);

  // Light polling so an auto-merge / new suggestion from the sweep shows up
  // without a manual reload.
  useEffect(() => {
    return startVisibleInterval(() => void refetch(), 60_000);
  }, [refetch]);

  function onResolved(id: string) {
    setData((d) => ({
      ...d,
      suggestions: d.suggestions.filter((s) => s.id !== id),
    }));
    void refetch();
  }

  function onPublished(id: string) {
    setData((d) => ({
      ...d,
      needsAttention: d.needsAttention.filter((n) => n.id !== id),
    }));
    void refetch();
  }

  const { suggestions, needsAttention, watching } = data;

  return (
    <div className="space-y-8">
      <section>
        <h2 className="mb-1 text-base font-semibold text-foreground">
          Suggested matches
        </h2>
        <p className="mb-3 text-sm text-muted-foreground">
          Likely-but-uncertain ties between a Scheduled post and a freshly
          detected live post. Confident matches (≥85%) tie automatically;
          these need your call.
        </p>
        {suggestions.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            No suggestions to review. Confident matches are tied automatically.
          </div>
        ) : (
          <div className="space-y-3">
            {suggestions.map((s) => (
              <SuggestionCard
                key={s.id}
                brand={brand}
                s={s}
                onResolved={onResolved}
              />
            ))}
          </div>
        )}
      </section>

      {watching.length > 0 && (
        <section>
          <h2 className="mb-1 flex items-center gap-2 text-base font-semibold text-foreground">
            <Eye className="size-4 text-blue-500" />
            Watching for publish
          </h2>
          <p className="mb-3 text-sm text-muted-foreground">
            Scheduled posts we&apos;re watching for their go-live — we&apos;ll
            auto-tie them the moment the live post is detected.
          </p>
          <div className="space-y-2">
            {watching.map((n: WatchingItemView) => (
              <Link
                key={n.id}
                href={`/${brand}/content/${n.id}`}
                className="flex items-center gap-3 rounded-md border border-blue-200 bg-blue-50/50 px-3 py-2 transition-colors hover:border-blue-300 dark:border-blue-900 dark:bg-blue-950/20"
              >
                <Eye className="size-4 shrink-0 text-blue-400" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">
                    {n.title || "(untitled)"}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {postTypeLabel(n.postType)} ·{" "}
                    {n.expectedPublishAt
                      ? `scheduled for ${fmt(n.expectedPublishAt, formatDate)}`
                      : n.scheduledNoDate
                        ? `no publish date · watching since ${fmt(n.scheduledAt, formatDate)}`
                        : `scheduled on ${fmt(n.scheduledAt, formatDate)}, no publish date set`}
                  </div>
                </div>
                <span className="text-xs text-muted-foreground">View →</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-1 flex items-center gap-2 text-base font-semibold text-foreground">
          <AlertTriangle className="size-4 text-amber-500" />
          Needs attention
        </h2>
        <p className="mb-3 text-sm text-muted-foreground">
          Scheduled posts we couldn&apos;t auto-mark as published within their
          window (sometimes a low-view post never gets detected). Paste the live
          link to mark it published; if it never went out, send it back to
          Ready or kill it.
        </p>
        {needsAttention.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            Nothing stuck. 🎉
          </div>
        ) : (
          <div className="space-y-2">
            {needsAttention.map((n: NeedsAttentionItemView) => (
              <NeedsAttentionRow
                key={n.id}
                brand={brand}
                n={n}
                onPublished={onPublished}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
