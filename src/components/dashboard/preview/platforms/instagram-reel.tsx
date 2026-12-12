"use client";

import { useState } from "react";
import {
  AlertTriangleIcon,
  Loader2Icon,
  PlayCircleIcon,
} from "lucide-react";
import { toast } from "sonner";
import { CaptionPanel } from "../caption-panel";
import { readLive, type SimulatorProps } from "../simulator-types";
import {
  DraftMediaDropZone,
  PlaceholderSlideRender,
} from "../draft-media-dropzone";
import { CoverDownloadButton, MediaActions, coverPictureSrc } from "../media-actions";
import { PLATFORM_MEDIA_RULES } from "@/lib/platform-media-rules";

export function InstagramReelSimulator({
  data,
  fieldMap,
  editable,
  liveContent,
  onLocalEdit,
  onCommit,
  itemId,
  onMediaMutated,
  onDraftMutated,
  descriptRenderState,
  descriptProcessingLabel,
  descriptProcessingDetail,
  descriptProjectUrl,
  draftAlgorithmRunning,
  mediaOverride,
}: SimulatorProps) {
  const caption = readLive(liveContent, fieldMap.caption, data.caption);
  // Show the render-state placeholder whenever Descript work isn't done.
  // Cover-image fallback slides (built from `posterS3Key` when no
  // `production_item_media` row exists yet) leave `data.slides[0].kind ==
  // "image"` — without this fix the "Awaiting render" placeholder + its
  // "Render now" button were hidden behind a static cover, leaving the
  // editor with no way to kick off the publish from the simulator.
  const hasArchivedVideo = data.slides.some(
    (s) => s.kind === "video" && !!s.url,
  );
  const showStatePlaceholder = !!descriptRenderState && !hasArchivedVideo;

  return (
    // Container query, not a viewport breakpoint — the preview pane is often
    // narrow (two-column Details + split-screen), so only place the caption
    // beside the 9:16 video once the PANE is wide enough; otherwise stack so
    // the caption keeps a readable, full-width column. See instagram-post.tsx.
    <div className="@container">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-4 @[34rem]:flex-row">
      {/* LEFT: 9:16 video player or render-state placeholder. No overlays
       *  on the video itself — the burned-in hook text already lives in
       *  the rendered MP4, and a duplicate simulator overlay just clashes
       *  with it. `group` on the wrapper enables the hover-reveal of the
       *  MediaActions overlay (Resync / Download / Copy). */}
      <div
        className={`group relative ${PLATFORM_MEDIA_RULES.instagram_reel.aspectClass} w-full max-w-[320px] shrink-0 overflow-hidden rounded-lg bg-black`}
      >
        {mediaOverride ? (
          <div className="absolute inset-0">{mediaOverride}</div>
        ) : showStatePlaceholder ? (
          <ReelStatePlaceholder
            state={descriptRenderState!}
            itemId={itemId}
            processingLabel={descriptProcessingLabel ?? null}
            processingDetail={descriptProcessingDetail ?? null}
          />
        ) : (
          <DraftMediaDropZone
            itemId={itemId}
            postType="instagram_reel"
            editable={editable}
            slides={data.slides}
            onMediaMutated={onMediaMutated}
          >
            {({ slides: enrichedSlides, placeholders }) => {
              const enriched = enrichedSlides[0];
              const placeholder = placeholders[0];
              return (
                <>
                  {enriched?.slide.kind === "video" && enriched.slide.url ? (
                    <>
                      <video
                        src={enriched.slide.url}
                        poster={enriched.slide.posterUrl ?? undefined}
                        controls
                        playsInline
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                      <MediaActions
                        src={enriched.slide.url}
                        kind="video"
                        editUrl={descriptProjectUrl}
                        after={coverPictureSrc(enriched.slide) ? <CoverDownloadButton src={coverPictureSrc(enriched.slide)!} /> : undefined}
                        onResync={async () => {
                          await triggerResync(itemId);
                        }}
                      />
                      {descriptRenderState === "rendering" && (
                        <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center px-2">
                          <div className="flex items-center gap-1.5 rounded-full bg-black/75 px-3 py-1.5 text-[11px] font-semibold text-white shadow-lg backdrop-blur-sm">
                            <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                            <span>Rendering MP4…</span>
                          </div>
                        </div>
                      )}
                    </>
                  ) : enriched?.slide.url ? (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={enriched.slide.url}
                        alt=""
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                      <MediaActions src={enriched.slide.url} />
                    </>
                  ) : placeholder ? (
                    <div className="absolute inset-0">
                      <PlaceholderSlideRender placeholder={placeholder} />
                    </div>
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center text-xs text-white/60">
                      Drag a video to add
                    </div>
                  )}
                  {enriched?.removeButton}
                </>
              );
            }}
          </DraftMediaDropZone>
        )}
      </div>

      {/* RIGHT: ig-embed-style sidebar — account avatar + handle +
       *  "Original audio", then a handle-prefixed editable caption, then
       *  a faux engagement rail. Visually mirrors instagram.com so the
       *  editor sees the post roughly as it'll ship. */}
      <CaptionPanel
        itemId={itemId}
        fieldKey={fieldMap.caption}
        value={caption}
        editable={editable}
        onLocalEdit={onLocalEdit}
        onCommit={onCommit}
        showRegenerate
        onRegenerated={onDraftMutated}
        variant="ig-embed"
        author={data.author}
        subtitle="Original audio"
        draftAlgorithmRunning={draftAlgorithmRunning}
      />
      </div>
    </div>
  );
}

/**
 * Re-sync the rendered MP4 from Descript. Hits the same endpoint as the
 * "Re-sync from Descript" button in the DescriptStatusPill popover, with
 * `force: true` so it kicks off a fresh publish job even if the existing
 * rendered MP4 looks complete. Used by the MediaActions overlay on the
 * playable video — editors who tweak the composition in Descript want to
 * pull the new render without digging into menus.
 */
async function triggerResync(itemId: string): Promise<void> {
  const res = await fetch(
    `/api/production-items/${itemId}/sync-descript-publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: true }),
    },
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `HTTP ${res.status}`);
  }
  toast.success("Re-syncing from Descript…", {
    description:
      "New MP4 will replace this one in ~2–10 min. The simulator updates automatically.",
  });
}

/**
 * Render-state placeholder shown inside the 9:16 frame while the MP4 is
 * rendering, awaiting render, or failed. Sub-states map to the existing
 * descript_publish_* columns; "awaiting" includes a Render now button so
 * editors can kick off a stuck render without leaving the page.
 */
function ReelStatePlaceholder({
  state,
  itemId,
  processingLabel,
  processingDetail,
}: {
  state: "processing" | "rendering" | "awaiting" | "failed";
  itemId: string;
  /** Phase-specific label for the "processing" state. Falls back to
   *  generic "Working on something…" when omitted. */
  processingLabel?: string | null;
  processingDetail?: string | null;
}) {
  const [retrying, setRetrying] = useState(false);

  async function handleRetry(force: boolean) {
    if (retrying) return;
    setRetrying(true);
    try {
      const res = await fetch(
        `/api/production-items/${itemId}/sync-descript-publish`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force }),
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Couldn't start render");
        return;
      }
      toast.success("Rendering MP4 in Descript…", {
        description: "Takes ~2–10 min. The video will appear here automatically.",
      });
    } finally {
      setRetrying(false);
    }
  }

  if (state === "processing") {
    // Same spinner UI as "rendering" — the visual treatment that already
    // works well per the user. Copy is phase-specific (parent computes it
    // from the descript-status response: "import", "Underlord layout-pack",
    // "queued"). Falls back to generic copy when the parent passes nothing.
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-white/80">
        <Loader2Icon className="h-7 w-7 animate-spin text-white/90" />
        <span className="text-sm font-semibold leading-tight">
          {processingLabel ?? "Working on your clip in Descript…"}
        </span>
        <span className="text-xs leading-snug text-white/55">
          {processingDetail ??
            "Hang tight — the video will appear here automatically when it's ready."}
        </span>
      </div>
    );
  }
  if (state === "rendering") {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-white/80">
        <Loader2Icon className="h-7 w-7 animate-spin text-white/90" />
        <span className="text-sm font-semibold leading-tight">
          Rendering MP4 in Descript…
        </span>
        <span className="text-xs leading-snug text-white/55">
          Usually 2–10 minutes. The video will appear here automatically.
        </span>
      </div>
    );
  }
  if (state === "awaiting") {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-white/80">
        <PlayCircleIcon className="h-9 w-9 text-white/60" strokeWidth={1.5} />
        <span className="text-sm font-semibold leading-tight">
          Awaiting render
        </span>
        <button
          type="button"
          onClick={() => void handleRetry(false)}
          disabled={retrying}
          className="rounded-md bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20 disabled:opacity-50"
        >
          {retrying ? "Starting…" : "Render now"}
        </button>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-white/80">
      <AlertTriangleIcon className="h-7 w-7 text-red-400" />
      <span className="text-sm font-semibold leading-tight text-red-300">
        Render failed
      </span>
      <button
        type="button"
        onClick={() => void handleRetry(true)}
        disabled={retrying}
        className="rounded-md bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20 disabled:opacity-50"
      >
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </div>
  );
}
