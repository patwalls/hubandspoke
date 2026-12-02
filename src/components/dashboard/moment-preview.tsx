"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PlayIcon } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { trackUsage } from "@/lib/usage/track";
import { momentLabel, momentWindow, pastMoment, playFrom } from "@/lib/clip-moment/window";
import { momentKey } from "@/lib/clip-moment/keys";
import { useEditableBrands } from "@/components/brand-access";
import type { IdeaNeighbours } from "./idea-nav";

/**
 * "Watch the moment" on a clip-idea queue row: plays just the idea's span of
 * the long video, with its words, so choosing which idea to cut doesn't take
 * opening the editor (which loads the whole source and leaves a draft behind).
 * Editors were opening ~80 never-seen ideas a month in the editor only to close
 * them again within 3 minutes. Project: watch-the-moment.
 *
 * M2: Skip kills the idea in one click (no reason asked; the toast's Undo
 *     brings it back) and moves on to the next idea's moment.
 * M3: ↓/↑ (or J/K) walk the queue's ideas in table order, Enter opens the
 *     editor (lib/clip-moment/keys.ts). The table owns which row is open.
 */

interface MomentData {
  startSec: number;
  endSec: number;
  videoUrl: string | null;
  segments: { startSec: number; endSec: number; text: string }[];
}

export function MomentPreview({
  clipIdeaId,
  hook,
  brand,
  itemBrand,
  open,
  onOpenChange,
  nav,
  onGo,
  onOpenEditor,
  onSkipped,
}: {
  clipIdeaId: string;
  hook: string;
  brand: string;
  /** The row's own brand (rows mix brands on /all): Skip needs edit access to it. */
  itemBrand: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where this idea sits among the queue's clip ideas, in table order. */
  nav: IdeaNeighbours | null;
  /** Open another idea's moment (one of nav.prev / nav.next). */
  onGo: (clipIdeaId: string) => void;
  onOpenEditor: () => void;
  /** The idea was skipped (true) or its skip undone (false): hide / show its row. */
  onSkipped: (skipped: boolean) => void;
}) {
  const editable = useEditableBrands();
  const canEdit = editable === "all" || editable.includes(itemBrand);
  const [skipping, setSkipping] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // Closing because the next row's preview is opening: don't hand focus back
  // to this row's ▶, or the new popover reads that as focus leaving it and
  // closes too.
  const handingOff = useRef(false);
  // Focus starts on Open in editor, never on Skip: Enter must not kill.
  const openRef = useRef<HTMLButtonElement | null>(null);
  const [data, setData] = useState<{ id: string; moment: MomentData } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!open || data?.id === clipIdeaId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/clip-ideas/${clipIdeaId}/preview`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const moment = (await res.json()) as MomentData;
        if (!cancelled) {
          setData({ id: clipIdeaId, moment });
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Couldn't load");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, clipIdeaId, data?.id]);

  // Arrived here by keyboard from another row: bring this row on screen so
  // the popover sits next to the idea it plays.
  useEffect(() => {
    if (!open) return;
    handingOff.current = false;
    triggerRef.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  const openEditor = () => {
    videoRef.current?.pause();
    trackUsage("queue:moment:to-editor", brand);
    onOpenChange(false);
    onOpenEditor();
  };

  const go = (to: string | null | undefined) => {
    if (!to) return;
    videoRef.current?.pause();
    trackUsage("queue:moment:nav", brand);
    handingOff.current = true;
    onGo(to);
  };

  async function triage(action: "kill" | "unkill"): Promise<boolean> {
    const res = await fetch(`/api/clip-ideas/${clipIdeaId}/triage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "kill" ? { action, killReason: null } : { action }),
    });
    return res.ok;
  }

  async function skip() {
    if (skipping) return;
    setSkipping(true);
    videoRef.current?.pause();
    trackUsage("queue:moment:skip", brand);
    try {
      if (!(await triage("kill"))) {
        toast.error("Couldn't skip this idea");
        return;
      }
      // Straight on to the next idea (or back up, at the end of the list).
      const to = nav?.next ?? nav?.prev ?? null;
      if (to) {
        handingOff.current = true;
        onGo(to);
      } else onOpenChange(false);
      onSkipped(true);
      toast(`Skipped "${hook}"`, {
        duration: 6000,
        action: {
          label: "Undo",
          onClick: () => {
            trackUsage("queue:moment:skip-undo", brand);
            void triage("unkill")
              .catch(() => false)
              .then((ok) => {
                if (ok) onSkipped(false);
                else toast.error("Couldn't bring it back");
              });
          },
        },
      });
    } catch {
      toast.error("Couldn't skip this idea");
    } finally {
      setSkipping(false);
    }
  }

  // Keys while this preview is open (M3). On the document, not the popup:
  // focus may sit on the trigger, the video or nowhere in particular.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    onKey.current = (e: KeyboardEvent) => {
      const action = momentKey({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        targetTag: (e.target as HTMLElement | null)?.tagName ?? null,
      });
      if (!action) return;
      e.preventDefault();
      if (action === "open") openEditor();
      else go(action === "next" ? nav?.next : nav?.prev);
    };
  });
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => onKey.current(e);
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open]);

  const moment = data?.id === clipIdeaId ? data.moment : null;
  const win = useMemo(() => (moment ? momentWindow(moment.startSec, moment.endSec) : null), [moment]);
  const words = moment?.segments.map((s) => s.text.trim()).join(" ") ?? "";

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (next) trackUsage("queue:moment:open", brand);
      }}
    >
      <PopoverTrigger
        ref={triggerRef}
        aria-label="Watch the moment"
        title="Watch the moment"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[popup-open]:bg-accent data-[popup-open]:text-foreground"
      >
        <PlayIcon className="size-3" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[22rem] gap-2"
        aria-label="Clip idea moment"
        initialFocus={openRef}
        finalFocus={() => !handingOff.current}
      >
        <p className="text-sm font-medium leading-snug">{hook}</p>
        {error ? (
          <p className="text-xs text-muted-foreground">Couldn&apos;t load this moment ({error}).</p>
        ) : !moment ? (
          <div className="aspect-video w-full animate-pulse rounded-md bg-muted" />
        ) : !moment.videoUrl || !win ? (
          <p className="text-xs text-muted-foreground">No archived video to play for this idea yet.</p>
        ) : (
          <video
            ref={videoRef}
            src={moment.videoUrl}
            controls
            autoPlay
            playsInline
            preload="metadata"
            className="aspect-video w-full rounded-md bg-black"
            onLoadedMetadata={(e) => {
              e.currentTarget.currentTime = win.start;
            }}
            onPlay={(e) => {
              const from = playFrom(e.currentTarget.currentTime, win);
              if (from != null) e.currentTarget.currentTime = from;
            }}
            onTimeUpdate={(e) => {
              if (pastMoment(e.currentTarget.currentTime, win)) e.currentTarget.pause();
            }}
          />
        )}
        {win && <p className="text-[11px] tabular-nums text-muted-foreground">{momentLabel(win)}</p>}
        {words && (
          <p className="max-h-24 overflow-y-auto text-xs leading-relaxed text-muted-foreground">{words}</p>
        )}
        <div className="flex items-center gap-2">
          {nav && (
            <span className="mr-auto text-[11px] tabular-nums text-muted-foreground" title="↓ / J next idea · ↑ / K previous · Enter opens the editor">
              {nav.position} of {nav.total} · ↑↓ · ↵
            </span>
          )}
          {canEdit && (
            <Button
              size="sm"
              variant="ghost"
              className={nav ? undefined : "ml-auto"}
              disabled={skipping}
              onClick={() => void skip()}
              title="Kill this idea without a reason. Undo brings it back."
            >
              Skip
            </Button>
          )}
          <Button ref={openRef} size="sm" className={nav || canEdit ? undefined : "ml-auto"} onClick={openEditor}>
            Open in editor
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
