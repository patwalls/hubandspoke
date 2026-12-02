"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PlayIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { trackUsage } from "@/lib/usage/track";
import { momentLabel, momentWindow, pastMoment, playFrom } from "@/lib/clip-moment/window";

/**
 * "Watch the moment" on a clip-idea queue row: plays just the idea's span of
 * the long video, with its words, so choosing which idea to cut doesn't take
 * opening the editor (which loads the whole source and leaves a draft behind).
 * Editors were opening ~80 never-seen ideas a month in the editor only to close
 * them again within 3 minutes. Project: watch-the-moment (M1).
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
  onOpenEditor,
}: {
  clipIdeaId: string;
  hook: string;
  brand: string;
  onOpenEditor: () => void;
}) {
  const [open, setOpen] = useState(false);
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

  const moment = data?.id === clipIdeaId ? data.moment : null;
  const win = useMemo(() => (moment ? momentWindow(moment.startSec, moment.endSec) : null), [moment]);
  const words = moment?.segments.map((s) => s.text.trim()).join(" ") ?? "";

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) trackUsage("queue:moment:open", brand);
      }}
    >
      <PopoverTrigger
        aria-label="Watch the moment"
        title="Watch the moment"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[popup-open]:bg-accent data-[popup-open]:text-foreground"
      >
        <PlayIcon className="size-3" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[22rem] gap-2" aria-label="Clip idea moment">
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
        <div className="flex justify-end">
          <Button
            size="sm"
            onClick={() => {
              videoRef.current?.pause();
              trackUsage("queue:moment:to-editor", brand);
              setOpen(false);
              onOpenEditor();
            }}
          >
            Open in editor
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
