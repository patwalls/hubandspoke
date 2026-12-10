"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { PlatformIcon } from "@/components/ui/platform-icon";
import { postTypeDisplay } from "@/lib/platforms";
import { trackUsage } from "@/lib/usage/track";
import {
  groupSuggestions,
  suggestionWhy,
  type SuggestionRow,
} from "@/lib/formats/bulk-suggest";

interface View {
  unformatted: number;
  unsorted: number;
  noFit: number;
  skipped: number;
  sorting: boolean;
  suggestions: SuggestionRow[];
}

const POLL_MS = 3000;

/**
 * "Suggest formats" (posts-find-their-format M3): the brand's recent posts
 * with no format, sorted into its formats by the worker (rules first, then
 * AI). Everything starts ticked; untick what's wrong, Skip what fits nothing,
 * and set them all in one click. Opens from the Formats page's
 * "N posts have no format" line.
 */
export function FormatSuggestionsDialog({
  brand,
  open,
  onOpenChange,
  onApplied,
}: {
  brand: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApplied: () => void;
}) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Unticked ids. Everything new starts ticked.
  const [off, setOff] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const started = useRef(false);

  const load = useCallback(async (): Promise<View | null> => {
    const r = await fetch(`/api/formats/suggestions?brand=${encodeURIComponent(brand)}`);
    if (!r.ok) {
      setError("Couldn't load suggestions");
      return null;
    }
    const v = (await r.json()) as View;
    setView(v);
    return v;
  }, [brand]);

  // On open: load, and start the sort when posts are waiting for one.
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    let cancelled = false;
    setError(null);
    (async () => {
      const v = await load();
      if (cancelled || !v || started.current) return;
      started.current = true;
      if (v.unsorted > 0 && !v.sorting) {
        const r = await fetch("/api/formats/suggestions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ brand }),
        });
        if (!cancelled && r.ok && ((await r.json()) as { started: boolean }).started) {
          setView((cur) => (cur ? { ...cur, sorting: true } : cur));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, brand, load]);

  // While the worker sorts, poll so picks appear as they land.
  const sorting = !!view?.sorting;
  useEffect(() => {
    if (!open || !sorting) return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [open, sorting, load]);

  const groups = useMemo(() => groupSuggestions(view?.suggestions ?? []), [view]);
  const ticked = useMemo(
    () => (view?.suggestions ?? []).filter((s) => !off.has(s.id)),
    [view, off],
  );

  const toggle = (ids: string[], on: boolean) =>
    setOff((cur) => {
      const next = new Set(cur);
      for (const id of ids) {
        if (on) next.delete(id);
        else next.add(id);
      }
      return next;
    });

  async function skip(id: string) {
    trackUsage("formats:suggest:skip", brand);
    setView((cur) => (cur ? { ...cur, skipped: cur.skipped + 1, suggestions: cur.suggestions.filter((s) => s.id !== id) } : cur));
    await fetch("/api/formats/suggestions/skip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand, ids: [id] }),
    }).catch(() => {});
  }

  async function accept() {
    if (ticked.length === 0) return;
    setSaving(true);
    try {
      const r = await fetch("/api/formats/suggestions/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brand,
          picks: ticked.map((s) => ({ id: s.id, formatName: s.formatName })),
        }),
      });
      if (!r.ok) throw new Error();
      const { accepted } = (await r.json()) as { accepted: number };
      trackUsage(`formats:suggest:accept:${ticked.length === view?.suggestions.length ? "all" : "some"}`, brand);
      toast.success(`Set the format on ${accepted.toLocaleString()} ${accepted === 1 ? "post" : "posts"}`);
      setOff(new Set());
      onApplied();
      await load();
    } catch {
      toast.error("Couldn't set the formats");
    } finally {
      setSaving(false);
    }
  }

  const waiting = !view && !error;
  const nothing = view && !sorting && view.suggestions.length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-2xl" data-testid="format-suggestions-dialog">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>Suggested formats</DialogTitle>
          <DialogDescription>
            AI sorted the posts from the last 90 days that have no format into this brand&apos;s formats.
            Untick any that are wrong, then set them all at once.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-[160px] flex-1 overflow-y-auto px-5 py-3">
          {error && <p className="text-sm text-destructive">{error}</p>}
          {waiting && <Loader2Icon className="mx-auto mt-10 size-5 animate-spin text-muted-foreground" />}
          {sorting && (
            <p className="mb-3 flex items-center gap-2 text-xs text-muted-foreground" data-testid="format-suggestions-sorting">
              <Loader2Icon className="size-3.5 animate-spin" />
              Sorting {view!.unsorted.toLocaleString()} {view!.unsorted === 1 ? "post" : "posts"}… picks appear here as they land.
            </p>
          )}
          {nothing && (
            <p className="mt-8 text-center text-sm text-muted-foreground">
              {view!.unformatted === 0
                ? "Every recent post has a format."
                : "No suggestions: none of the posts left looks like one of this brand's formats."}
            </p>
          )}
          {groups.map((g) => {
            const ids = g.rows.map((r) => r.id);
            const allOn = ids.every((id) => !off.has(id));
            return (
              <section key={g.formatName} className="mb-4" data-testid="format-suggestions-group">
                <label className="sticky top-0 z-10 flex cursor-pointer items-center gap-2 bg-background py-1.5 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={allOn}
                    onChange={(e) => toggle(ids, e.target.checked)}
                    className="size-3.5 accent-foreground"
                  />
                  {g.formatName}
                  <span className="text-xs font-normal text-muted-foreground">{g.rows.length}</span>
                </label>
                <ul className="divide-y divide-border rounded-md border border-border">
                  {g.rows.map((r) => (
                    <li key={r.id} className="group flex items-start gap-2 px-2.5 py-2" data-testid="format-suggestion-row">
                      <input
                        type="checkbox"
                        checked={!off.has(r.id)}
                        onChange={(e) => toggle([r.id], e.target.checked)}
                        className="mt-1 size-3.5 shrink-0 accent-foreground"
                        aria-label={`Set ${g.formatName} on ${r.title ?? "this post"}`}
                      />
                      <PlatformIcon platform={postTypeDisplay(r.postType).platform} size={13} className="mt-1" />
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/${brand}/content/${r.id}`}
                          target="_blank"
                          className="line-clamp-1 text-sm hover:underline"
                        >
                          {r.title?.trim() || "(no title)"}
                        </Link>
                        <p className="line-clamp-1 text-xs text-muted-foreground">
                          {postTypeDisplay(r.postType).label ?? r.postType ?? "Post"}
                          {r.publishedDate ? ` · ${r.publishedDate}` : ""} · {suggestionWhy(r)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void skip(r.id)}
                        className="shrink-0 text-xs text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100 focus:opacity-100"
                        title="This post fits no format — keep it without one"
                      >
                        Skip
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>

        <DialogFooter className="items-center border-t border-border px-5 py-3 sm:justify-between">
          <p className="text-xs text-muted-foreground" data-testid="format-suggestions-tally">
            {view
              ? [
                  view.noFit > 0 && `${view.noFit.toLocaleString()} fit no format`,
                  view.skipped > 0 && `${view.skipped.toLocaleString()} skipped`,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : ""}
          </p>
          <Button onClick={() => void accept()} disabled={saving || ticked.length === 0} data-testid="format-suggestions-accept">
            {saving && <Loader2Icon className="size-3.5 animate-spin" />}
            Set {ticked.length.toLocaleString()} {ticked.length === 1 ? "format" : "formats"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
